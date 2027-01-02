use crate::{
    link::{self, Credentials, Link},
    mdns,
    Result,
};
use andromeda_connect_proto::{
    encode_packet, identity_packet, parse_discovery_identity, parse_packet, IdentityBody,
};
use socket2::{Domain, Protocol, SockRef, Socket, TcpKeepalive, Type};
use std::{
    collections::{BTreeMap, BTreeSet},
    future::poll_fn,
    io,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV6},
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::{
    net::{TcpListener, TcpStream, UdpSocket},
    sync::{mpsc, watch},
    task::{Id, JoinSet},
};
use zbus::{export::futures_core::Stream, Connection, MatchRule, MessageStream};

const MAX_INCOMING: usize = 16;
const MAX_INCOMING_PER_IP: usize = 2;
const MAX_OUTGOING_PER_POOL: usize = 8;
const RETRY_DELAY: Duration = Duration::from_secs(30);
const MAX_FAILED_ADDRESSES: usize = 256;
// Bounded discovery retries after a paired link drops, so a transient loss
// heals without waiting for the phone to announce or the user to tap Try again.
const RECONNECT_DELAYS: [Duration; 5] = [
    Duration::from_secs(1),
    Duration::from_secs(3),
    Duration::from_secs(10),
    Duration::from_secs(30),
    Duration::from_secs(60),
];

struct Reconnect {
    attempt: usize,
    deadline: Option<Instant>,
}

impl Reconnect {
    fn new() -> Self {
        Self {
            attempt: 0,
            deadline: None,
        }
    }

    fn reset(&mut self) {
        self.attempt = 0;
        self.deadline = None;
    }

    fn start(&mut self, now: Instant) {
        self.attempt = 0;
        self.deadline = Some(now + RECONNECT_DELAYS[0]);
    }

    fn deadline(&self) -> Option<Instant> {
        self.deadline
    }

    fn fired(&mut self, now: Instant) {
        self.attempt += 1;
        self.deadline = RECONNECT_DELAYS
            .get(self.attempt)
            .map(|delay| now + *delay);
    }
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
struct OutgoingKey {
    id: String,
    address: SocketAddr,
}

enum Handshake {
    Incoming(IpAddr),
    Outgoing { key: OutgoingKey, paired: bool },
}

struct HandshakeBudget<K> {
    active: BTreeMap<K, Handshake>,
    failed: BTreeMap<OutgoingKey, Instant>,
}

impl<K: Ord> HandshakeBudget<K> {
    fn new() -> Self {
        Self {
            active: BTreeMap::new(),
            failed: BTreeMap::new(),
        }
    }

    fn allows_incoming(&self, ip: IpAddr) -> bool {
        let mut incoming = 0;
        let mut from_ip = 0;
        for attempt in self.active.values() {
            if let Handshake::Incoming(peer) = attempt {
                incoming += 1;
                from_ip += usize::from(*peer == ip);
            }
        }
        incoming < MAX_INCOMING && from_ip < MAX_INCOMING_PER_IP
    }

    fn allows_outgoing(&self, key: &OutgoingKey, paired: bool, now: Instant) -> bool {
        if self
            .failed
            .get(key)
            .is_some_and(|failed| now.duration_since(*failed) < RETRY_DELAY)
        {
            return false;
        }
        let mut pool = 0;
        let mut device = 0;
        for attempt in self.active.values() {
            let Handshake::Outgoing {
                key: other,
                paired: other_paired,
            } = attempt
            else {
                continue;
            };
            if key == other || (!paired && !other_paired && key.address.ip() == other.address.ip())
            {
                return false;
            }
            // Each attempt keeps its original slot. The current pairing state
            // determines the rules for new attempts, including the per-id limit.
            pool += usize::from(paired == *other_paired);
            device += usize::from(key.id == other.id);
        }
        pool < MAX_OUTGOING_PER_POOL && device < if paired { 2 } else { 1 }
    }

    fn finish(&mut self, task: K, failed: bool, now: Instant) {
        let Some(Handshake::Outgoing { key, .. }) = self.active.remove(&task) else {
            return;
        };
        if !failed {
            return;
        }
        self.failed.insert(key, now);
        if self.failed.len() > MAX_FAILED_ADDRESSES {
            let oldest = self.failed.iter().min_by_key(|(_, time)| *time).unwrap().0;
            self.failed.remove(&oldest.clone());
        }
    }
}

#[derive(Clone)]
pub struct Config {
    pub identity: IdentityBody,
    pub credentials: Credentials,
}

/// `clipboard` is advertised only while clipboard sync is on, because a phone sends its
/// clipboard as soon as it links to a computer that lists it.
pub fn our_identity(id: String, name: String, kind: String, clipboard: bool) -> IdentityBody {
    let mut identity = IdentityBody {
        device_id: id,
        device_name: name,
        device_type: kind,
        protocol_version: 8,
        tcp_port: Some(1716),
        incoming_capabilities: [
            "kdeconnect.battery",
            "kdeconnect.notification",
            "kdeconnect.telephony",
            "kdeconnect.sftp",
            "kdeconnect.share.request",
        ]
        .map(String::from)
        .into(),
        outgoing_capabilities: [
            "kdeconnect.battery.request",
            "kdeconnect.notification.request",
            "kdeconnect.notification.reply",
            "kdeconnect.notification.action",
            "kdeconnect.findmyphone.request",
            "kdeconnect.telephony.request_mute",
            "kdeconnect.sftp.request",
            "kdeconnect.share.request",
        ]
        .map(String::from)
        .into(),
    };
    if clipboard {
        for capabilities in [
            &mut identity.incoming_capabilities,
            &mut identity.outgoing_capabilities,
        ] {
            capabilities.push("kdeconnect.clipboard".into());
        }
    }
    identity
}
fn bind_tcp(address: SocketAddr) -> io::Result<TcpListener> {
    let domain = Domain::for_address(address);
    let socket = Socket::new(domain, Type::STREAM, Some(Protocol::TCP))?;
    socket.set_reuse_address(true)?;
    if domain == Domain::IPV6 {
        socket.set_only_v6(false)?;
    }
    socket.set_nonblocking(true)?;
    socket.bind(&address.into())?;
    socket.listen(32)?;
    TcpListener::from_std(socket.into())
}
fn tcp_listener() -> io::Result<TcpListener> {
    for port in 1716..=1764 {
        match bind_tcp(SocketAddr::from((Ipv6Addr::UNSPECIFIED, port))) {
            Ok(listener) => return Ok(listener),
            // A v6-only listener may already occupy this port. Try the next
            // port so the port we advertise can serve both address families.
            Err(error) if error.kind() == io::ErrorKind::AddrInUse => continue,
            Err(_) => {}
        }
        if let Ok(listener) = bind_tcp(SocketAddr::from((Ipv4Addr::UNSPECIFIED, port))) {
            return Ok(listener);
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AddrInUse,
        "no Connect port available",
    ))
}

pub const PAYLOAD_PORTS: std::ops::RangeInclusive<u16> = 1739..=1764;
static PAYLOAD_LISTENERS: Mutex<BTreeSet<SocketAddr>> = Mutex::new(BTreeSet::new());

pub struct PayloadPort(SocketAddr);
impl PayloadPort {
    pub fn port(&self) -> u16 {
        self.0.port()
    }
}
impl Drop for PayloadPort {
    fn drop(&mut self) {
        if let Ok(mut active) = PAYLOAD_LISTENERS.lock() {
            active.remove(&self.0);
        }
    }
}

pub fn payload_listener(mut address: SocketAddr) -> io::Result<(TcpListener, PayloadPort)> {
    // Keep a port reserved until its upload ends, even after closing the
    // listener. SO_REUSEADDR would otherwise let concurrent uploads reuse it.
    let mut active = PAYLOAD_LISTENERS
        .lock()
        .map_err(|_| io::Error::other("payload ports unavailable"))?;
    for port in PAYLOAD_PORTS {
        address.set_port(port);
        if active.contains(&address) {
            continue;
        }
        match bind_tcp(address) {
            Ok(listener) => {
                active.insert(address);
                return Ok((listener, PayloadPort(address)));
            }
            Err(error) if error.kind() == io::ErrorKind::AddrInUse => continue,
            Err(error) => return Err(error),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AddrInUse,
        "no payload port available",
    ))
}

async fn handshake(
    stream: TcpStream,
    outer: Option<IdentityBody>,
    config: &Config,
) -> Result<Link> {
    keepalive(&stream)?;
    let mut local = stream.local_addr()?;
    local.set_ip(local.ip().to_canonical());
    let mut peer = stream.peer_addr()?;
    peer.set_ip(peer.ip().to_canonical());
    let mut link = link::handshake(stream, outer, &config.identity, &config.credentials).await?;
    link.address = Some(peer);
    link.local_address = Some(local);
    Ok(link)
}

fn udp_socket(v6: bool) -> io::Result<UdpSocket> {
    let domain = if v6 { Domain::IPV6 } else { Domain::IPV4 };
    let socket = Socket::new(domain, Type::DGRAM, Some(Protocol::UDP))?;
    socket.set_reuse_address(true)?;
    socket.set_reuse_port(true)?;
    if v6 {
        socket.set_only_v6(true)?;
    } else {
        socket.set_broadcast(true)?;
    }
    socket.set_nonblocking(true)?;
    let addr = if v6 {
        SocketAddr::from((Ipv6Addr::UNSPECIFIED, 1716))
    } else {
        SocketAddr::from((Ipv4Addr::UNSPECIFIED, 1716))
    };
    socket.bind(&addr.into())?;
    UdpSocket::from_std(socket.into())
}
fn keepalive(stream: &TcpStream) -> io::Result<()> {
    // Gentle on phone battery; Connected may lag a lost phone by about 4 minutes.
    SockRef::from(stream).set_tcp_keepalive(
        &TcpKeepalive::new()
            .with_time(Duration::from_secs(180))
            .with_interval(Duration::from_secs(15))
            .with_retries(3),
    )
}
fn interface_indices() -> Vec<u32> {
    let mut indices = Vec::new();
    // SAFETY: if_nameindex returns a zero-terminated allocation. Walk at most
    // 256 entries and always release it with its matching libc function.
    unsafe {
        let interfaces = libc::if_nameindex();
        if !interfaces.is_null() {
            for n in 0..256 {
                let interface = &*interfaces.add(n);
                if interface.if_index == 0 {
                    break;
                }
                indices.push(interface.if_index);
            }
            libc::if_freenameindex(interfaces);
        }
    }
    indices
}
async fn broadcast(
    v4: Option<&UdpSocket>,
    v6: Option<&UdpSocket>,
    identity: &IdentityBody,
) -> Result<()> {
    let packet = encode_packet(&identity_packet(identity)?)?;
    if let Some(socket) = v4 {
        let _ = socket.send_to(&packet, (Ipv4Addr::BROADCAST, 1716)).await;
    }
    if let Some(socket) = v6 {
        let group = "ff02::1".parse::<Ipv6Addr>()?;
        for index in interface_indices() {
            let _ = socket.join_multicast_v6(&group, index);
            let _ = socket
                .send_to(&packet, SocketAddrV6::new(group, 1716, 0, index))
                .await;
        }
    }
    Ok(())
}
async fn receive(socket: Option<&UdpSocket>, bytes: &mut [u8]) -> io::Result<(usize, SocketAddr)> {
    match socket {
        Some(socket) => socket.recv_from(bytes).await,
        None => std::future::pending().await,
    }
}
async fn network_changes(refresh: watch::Sender<u64>) -> Result<()> {
    let bus = Connection::system().await?;
    let rule = MatchRule::builder()
        .msg_type(zbus::message::Type::Signal)
        .sender("org.freedesktop.NetworkManager")
        .path("/org/freedesktop/NetworkManager")
        .interface("org.freedesktop.DBus.Properties")
        .member("PropertiesChanged")
        .add_arg("org.freedesktop.NetworkManager")
        .build()?;
    let mut signals =
        MessageStream::for_match_rule(rule, &bus, std::num::NonZeroUsize::new(8)).await?;
    // This task only parses and updates a coalescing watch; it never awaits
    // a method call or channel capacity while the stream needs draining.
    while let Some(message) = poll_fn(|cx| std::pin::Pin::new(&mut signals).poll_next(cx)).await {
        let message = message?;
        let Ok((interface, changed, invalidated)) = message.body().deserialize::<(
            String,
            std::collections::HashMap<String, zbus::OwnedVariant>,
            Vec<String>,
        )>() else {
            continue;
        };
        if interface == "org.freedesktop.NetworkManager"
            && ["PrimaryConnection", "Connectivity"]
                .iter()
                .any(|property| {
                    changed.contains_key(*property) || invalidated.iter().any(|p| p == property)
                })
        {
            refresh.send_modify(|generation| *generation = generation.wrapping_add(1));
        }
    }
    Ok(())
}

fn forward_link(links: &mpsc::Sender<Link>, link: Link) -> bool {
    match links.try_send(link) {
        Ok(()) => true,
        Err(mpsc::error::TrySendError::Full(link)) => {
            drop(link);
            tracing::debug!("Connect link queue full; dropped");
            true
        }
        Err(mpsc::error::TrySendError::Closed(_)) => false,
    }
}

pub async fn run(
    mut config: Config,
    links: mpsc::Sender<Link>,
    mut connected: watch::Receiver<BTreeSet<String>>,
    paired: watch::Receiver<BTreeSet<String>>,
    mut refresh: watch::Receiver<u64>,
    refresh_tx: watch::Sender<u64>,
) -> Result<()> {
    let listener = tcp_listener()?;
    config.identity.tcp_port = Some(listener.local_addr()?.port());
    let v4 = udp_socket(false).ok();
    let v6 = udp_socket(true).ok();
    if v4.is_none() && v6.is_none() {
        return Err("no UDP socket available".into());
    }
    let mut monitor = JoinSet::new();
    monitor.spawn(network_changes(refresh_tx));
    let (mdns_peers, mut mdns_incoming) = mpsc::channel(32);
    monitor.spawn(mdns::run(
        config.identity.clone(),
        config.identity.tcp_port.unwrap_or(1716),
        mdns_peers,
    ));
    let mut mdns_seen = BTreeMap::new();
    let mut handshakes = JoinSet::new();
    let mut budget = HandshakeBudget::new();
    let mut bytes4 = vec![0u8; 65536];
    let mut bytes6 = vec![0u8; 65536];
    let mut reconnect = Reconnect::new();
    let mut connected_seen = connected.borrow().clone();
    broadcast(v4.as_ref(), v6.as_ref(), &config.identity).await?;
    loop {
        let reconnect_deadline = reconnect.deadline();
        tokio::select! {
            accepted = listener.accept() => {
                let Ok((stream, addr)) = accepted else { continue };
                let ip = addr.ip().to_canonical();
                if !budget.allows_incoming(ip) { continue; }
                let config = config.clone();
                let task = handshakes.spawn(async move {
                    handshake(stream, None, &config).await
                });
                budget.active.insert(task.id(), Handshake::Incoming(ip));
            }
            datagram = receive(v4.as_ref(), &mut bytes4) => {
                let Ok((len,addr)) = datagram else { continue };
                discover(&bytes4[..len], addr, &config, &connected, &paired, &mut budget, &mut handshakes);
            }
            datagram = receive(v6.as_ref(), &mut bytes6) => {
                let Ok((len,addr)) = datagram else { continue };
                discover(&bytes6[..len], addr, &config, &connected, &paired, &mut budget, &mut handshakes);
            }
            Some(peer) = mdns_incoming.recv() => {
                mdns_seen.insert(peer.identity.device_id.clone(), peer.clone());
                consider(peer.identity, peer.address, &config, &connected, &paired, &mut budget, &mut handshakes);
            }
            Some(result) = handshakes.join_next_with_id() => {
                let (task, result) = match result {
                    Ok((task, result)) => (task, result),
                    Err(error) => (error.id(), Err(error.into())),
                };
                budget.finish(task, result.is_err(), Instant::now());
                match result {
                    Ok(link) => {
                        if !forward_link(&links, link) { return Ok(()); }
                    }
                    Err(_) => tracing::debug!("Connect handshake dropped"),
                }
            }
            changed = connected.changed() => {
                if changed.is_err() { return Ok(()); }
                let next = connected.borrow_and_update().clone();
                let paired_now = paired.borrow().clone();
                let dropped = connected_seen
                    .iter()
                    .any(|id| !next.contains(id) && paired_now.contains(id));
                let linked = next
                    .iter()
                    .any(|id| !connected_seen.contains(id) && paired_now.contains(id));
                if dropped {
                    reconnect.start(Instant::now());
                    tracing::debug!("Connect paired link lost; retrying discovery");
                } else if linked {
                    reconnect.reset();
                }
                connected_seen = next;
            }
            changed = refresh.changed() => {
                if changed.is_err() { return Ok(()); }
                broadcast(v4.as_ref(),v6.as_ref(),&config.identity).await?;
                for peer in mdns_seen.values() {
                    consider(peer.identity.clone(), peer.address, &config, &connected, &paired, &mut budget, &mut handshakes);
                }
            }
            _ = async {
                match reconnect_deadline {
                    Some(deadline) => tokio::time::sleep_until(
                        tokio::time::Instant::from_std(deadline),
                    ).await,
                    None => std::future::pending().await,
                }
            } => {
                reconnect.fired(Instant::now());
                broadcast(v4.as_ref(),v6.as_ref(),&config.identity).await?;
                for peer in mdns_seen.values() {
                    consider(peer.identity.clone(), peer.address, &config, &connected, &paired, &mut budget, &mut handshakes);
                }
            }
        }
    }
}
fn discover(
    bytes: &[u8],
    address: SocketAddr,
    config: &Config,
    connected: &watch::Receiver<BTreeSet<String>>,
    paired: &watch::Receiver<BTreeSet<String>>,
    budget: &mut HandshakeBudget<Id>,
    handshakes: &mut JoinSet<Result<Link>>,
) {
    let Ok(identity) = parse_packet(bytes).and_then(parse_discovery_identity) else {
        return;
    };
    consider(identity, address, config, connected, paired, budget, handshakes);
}

fn consider(
    identity: IdentityBody,
    mut address: SocketAddr,
    config: &Config,
    connected: &watch::Receiver<BTreeSet<String>>,
    paired: &watch::Receiver<BTreeSet<String>>,
    budget: &mut HandshakeBudget<Id>,
    handshakes: &mut JoinSet<Result<Link>>,
) {
    if identity.device_id == config.identity.device_id
        || connected.borrow().contains(&identity.device_id)
    {
        return;
    }
    let Some(port) = identity
        .tcp_port
        .filter(|port| (1716..=1764).contains(port))
    else {
        return;
    };
    address.set_port(port);
    let key = OutgoingKey {
        id: identity.device_id.clone(),
        address,
    };
    let paired = paired.borrow().contains(&key.id);
    if !budget.allows_outgoing(&key, paired, Instant::now()) {
        return;
    }
    let config = config.clone();
    let task = handshakes.spawn(async move {
        tokio::time::timeout(Duration::from_secs(10), async {
            let stream = TcpStream::connect(address).await?;
            handshake(stream, Some(identity), &config).await
        })
        .await
        .unwrap_or_else(|_| Err("handshake timeout".into()))
    });
    budget
        .active
        .insert(task.id(), Handshake::Outgoing { key, paired });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clipboard_support_is_advertised_only_while_on() {
        for enabled in [false, true] {
            let identity = our_identity("a".repeat(32), "Test".into(), "laptop".into(), enabled);
            for capabilities in [
                &identity.incoming_capabilities,
                &identity.outgoing_capabilities,
            ] {
                assert_eq!(
                    capabilities.iter().any(|c| c.contains("clipboard")),
                    enabled
                );
            }
        }
    }
    #[test]
    fn reconnect_runs_a_bounded_backoff_and_resets() {
        let start = Instant::now();
        let mut reconnect = Reconnect::new();
        assert_eq!(reconnect.deadline(), None);
        reconnect.start(start);
        let mut time = start;
        for delay in RECONNECT_DELAYS {
            let deadline = reconnect.deadline().unwrap();
            assert_eq!(deadline, time + delay);
            time = deadline;
            reconnect.fired(time);
        }
        assert_eq!(reconnect.deadline(), None);
        reconnect.start(time);
        reconnect.reset();
        assert_eq!(reconnect.deadline(), None);
        reconnect.start(time);
        assert_eq!(
            reconnect.deadline(),
            Some(time + RECONNECT_DELAYS[0])
        );
    }

    #[test]
    fn full_link_queue_drops_link_and_closed_queue_stops_loop() {
        let link = |id: &str| Link {
            stream: tokio::io::BufReader::new(Box::new(tokio::io::duplex(1).0)),
            identity: our_identity(id.into(), "Phone".into(), "phone".into(), false),
            certificate: Vec::new().into(),
            address: None,
            local_address: None,
        };
        let (links, mut receiver) = mpsc::channel(1);
        assert!(forward_link(&links, link("queued")));
        assert!(forward_link(&links, link("dropped")));
        assert_eq!(receiver.try_recv().unwrap().identity.device_id, "queued");
        assert!(matches!(
            receiver.try_recv(),
            Err(mpsc::error::TryRecvError::Empty)
        ));
        drop(receiver);
        assert!(!forward_link(&links, link("closed")));
    }

    fn peer(host: u8) -> IpAddr {
        Ipv4Addr::new(192, 0, 2, host).into()
    }

    fn outgoing(id: impl Into<String>, host: u8) -> OutgoingKey {
        OutgoingKey {
            id: id.into(),
            address: SocketAddr::new(peer(host), 1716),
        }
    }

    fn start_outgoing(
        budget: &mut HandshakeBudget<u8>,
        task: u8,
        key: OutgoingKey,
        paired: bool,
        now: Instant,
    ) {
        assert!(budget.allows_outgoing(&key, paired, now));
        budget
            .active
            .insert(task, Handshake::Outgoing { key, paired });
    }

    #[test]
    fn outgoing_pools_leave_other_budgets_free() {
        let mut budget = HandshakeBudget::new();
        let now = Instant::now();
        for host in 1..=8 {
            start_outgoing(
                &mut budget,
                host,
                outgoing(host.to_string(), host),
                false,
                now,
            );
        }
        let extra = outgoing("extra", 100);
        assert!(!budget.allows_outgoing(&extra, false, now));
        assert!(budget.allows_incoming(peer(1)));
        for host in 1..=8 {
            start_outgoing(
                &mut budget,
                host + 8,
                outgoing(format!("phone{host}"), host),
                true,
                now,
            );
        }
        assert!(!budget.allows_outgoing(&extra, true, now));
        assert!(budget.allows_incoming(peer(1)));
    }

    #[test]
    fn incoming_is_limited_per_ip_and_in_total() {
        let mut budget = HandshakeBudget::new();
        let now = Instant::now();
        for task in 0..16 {
            let ip = peer(task / 2 + 1);
            assert!(budget.allows_incoming(ip));
            budget.active.insert(task, Handshake::Incoming(ip));
            if task == 1 {
                assert!(!budget.allows_incoming(ip));
                assert!(budget.allows_incoming(peer(3)));
            }
        }
        assert!(!budget.allows_incoming(peer(9)));
        assert!(budget.allows_outgoing(&outgoing("new", 1), false, now));
        assert!(budget.allows_outgoing(&outgoing("phone", 2), true, now));
        budget.finish(0, true, now);
        assert!(budget.allows_incoming(peer(1)));
        assert!(budget.allows_incoming(peer(9)));
    }

    #[test]
    fn paired_id_can_open_two_distinct_addresses() {
        let mut budget = HandshakeBudget::new();
        let now = Instant::now();
        let dead = outgoing("phone", 1);
        start_outgoing(&mut budget, 0, dead.clone(), true, now);
        assert!(!budget.allows_outgoing(&dead, true, now));
        start_outgoing(&mut budget, 1, outgoing("phone", 2), true, now);
        let third = outgoing("phone", 3);
        assert!(!budget.allows_outgoing(&third, true, now));
        budget.finish(0, true, now);
        assert!(budget.allows_outgoing(&third, true, now));
    }

    #[test]
    fn unpairing_applies_unpaired_admission_rules() {
        let mut budget = HandshakeBudget::new();
        let now = Instant::now();
        start_outgoing(&mut budget, 0, outgoing("phone", 1), true, now);
        let other_address = outgoing("phone", 2);
        assert!(budget.allows_outgoing(&other_address, true, now));
        assert!(!budget.allows_outgoing(&other_address, false, now));
        budget.finish(0, false, now);
        start_outgoing(&mut budget, 1, other_address, false, now);
        assert!(!budget.allows_outgoing(&outgoing("phone", 3), false, now));
        let mut same_ip = outgoing("other", 2);
        same_ip.address.set_port(1717);
        assert!(!budget.allows_outgoing(&same_ip, false, now));
        assert!(budget.allows_outgoing(&same_ip, true, now));
    }

    #[test]
    fn failed_address_is_skipped_for_thirty_seconds_for_that_id() {
        let mut budget = HandshakeBudget::new();
        let now = Instant::now();
        let failed = outgoing("phone", 1);
        start_outgoing(&mut budget, 0, failed.clone(), true, now);
        budget.finish(0, true, now);
        assert!(budget.allows_outgoing(&outgoing("phone", 2), true, now));
        assert!(budget.allows_outgoing(&outgoing("other", 1), true, now));
        assert!(!budget.allows_outgoing(&failed, true, now + Duration::from_secs(29)));
        assert!(!budget.allows_outgoing(&failed, false, now + Duration::from_secs(29)));
        assert!(budget.allows_outgoing(&failed, true, now + Duration::from_secs(30)));
    }

    #[test]
    fn oldest_failed_address_is_evicted_at_the_limit() {
        let mut budget = HandshakeBudget::new();
        let now = Instant::now();
        for index in 0..=256 {
            let time = now + Duration::from_millis(index);
            start_outgoing(&mut budget, 0, outgoing(index.to_string(), 1), false, time);
            budget.finish(0, true, time);
        }
        let time = now + Duration::from_secs(1);
        assert_eq!(budget.failed.len(), 256);
        assert!(budget.allows_outgoing(&outgoing("0", 1), false, time));
        assert!(!budget.allows_outgoing(&outgoing("1", 1), false, time));
        assert!(!budget.allows_outgoing(&outgoing("256", 1), false, time));
    }

    #[test]
    fn outgoing_slots_release_on_success_error_and_timeout() {
        // A timeout arrives at the budget as an error at the handshake deadline.
        for (elapsed, failed) in [
            (Duration::ZERO, false),
            (Duration::ZERO, true),
            (Duration::from_secs(10), true),
        ] {
            let mut budget = HandshakeBudget::new();
            let now = Instant::now();
            for host in 1..=8 {
                start_outgoing(
                    &mut budget,
                    host,
                    outgoing(host.to_string(), host),
                    false,
                    now,
                );
            }
            let extra = outgoing("extra", 100);
            assert!(!budget.allows_outgoing(&extra, false, now));
            let completed = now + elapsed;
            budget.finish(1, failed, completed);
            assert!(budget.allows_outgoing(&extra, false, completed));
            assert_eq!(
                budget.allows_outgoing(&outgoing("1", 1), false, completed),
                !failed
            );
        }
    }
}
