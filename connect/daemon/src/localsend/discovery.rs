use super::{
    super::{
        discovery::{LocalSend, MAX_NEARBY},
        upgrade::{self, LanInterface},
    },
    model::{self, Announcement, Device, DATAGRAM_BYTES},
};
use andromeda_connect_quickshare::bwu::valid_v4;
use socket2::{Domain, SockAddr, SockRef, Socket, Type};
use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    io,
    net::{Ipv4Addr, SocketAddrV4},
    os::fd::{AsRawFd, FromRawFd, OwnedFd},
    time::Duration,
};
use tokio::{io::unix::AsyncFd, net::UdpSocket, time::Instant};

const PEER_LIFETIME: Duration = Duration::from_secs(60);
const RATE_WINDOW: Duration = Duration::from_secs(1);
const PER_SECOND: usize = 20;
const RATE_IPS: usize = 256;

pub(super) struct Multicast {
    pub socket: UdpSocket,
    joined: Vec<Ipv4Addr>,
    target: SocketAddrV4,
}

impl Multicast {
    pub fn bind(target: SocketAddrV4, interfaces: &[LanInterface]) -> io::Result<Self> {
        let socket = Socket::new(Domain::IPV4, Type::DGRAM, None)?;
        socket.set_reuse_address(true)?;
        socket.set_nonblocking(true)?;
        socket.bind(&SockAddr::from(SocketAddrV4::new(
            Ipv4Addr::UNSPECIFIED,
            target.port(),
        )))?;
        let mut joined = Vec::new();
        if target.ip().is_multicast() {
            socket.set_multicast_ttl_v4(1)?;
            for interface in interfaces {
                if !joined.contains(&interface.address)
                    && socket
                        .join_multicast_v4(target.ip(), &interface.address)
                        .is_ok()
                {
                    joined.push(interface.address);
                }
            }
            if joined.is_empty() {
                return Err(io::Error::other("no LocalSend multicast interface"));
            }
        }
        Ok(Self {
            socket: UdpSocket::from_std(socket.into())?,
            joined,
            target,
        })
    }

    pub async fn announce(&self, own: &Device, announce: bool) {
        let Ok(bytes) = serde_json::to_vec(&Announcement {
            device: own.clone(),
            announce,
        }) else {
            return;
        };
        if !self.target.ip().is_multicast() {
            let _ = self.socket.send_to(&bytes, self.target).await;
        }
        for address in &self.joined {
            if SockRef::from(&self.socket)
                .set_multicast_if_v4(address)
                .is_ok()
            {
                let _ = self.socket.send_to(&bytes, self.target).await;
            }
        }
    }
}

pub(super) fn on_subnet(interfaces: &[LanInterface], target: SocketAddrV4, ip: Ipv4Addr) -> bool {
    if cfg!(any(test, feature = "connect-test")) && target.ip().is_loopback() && ip.is_loopback() {
        return true;
    }
    valid_v4(ip) && interfaces.iter().any(|interface| interface.contains(ip))
}

pub(super) async fn interfaces(target: SocketAddrV4) -> io::Result<Vec<LanInterface>> {
    if cfg!(feature = "connect-test") && !target.ip().is_multicast() {
        // connect-test.sh supplies its LAN on a dummy device in a private namespace.
        return Ok(upgrade::interfaces()?
            .1
            .into_iter()
            .filter(|interface| interface.name == "d0")
            .collect());
    }
    upgrade::active_lan_interfaces().await
}

// Route netlink signals link and IPv4 address changes even without NetworkManager.
pub(super) struct Network(AsyncFd<OwnedFd>);
impl Network {
    pub fn open() -> io::Result<Self> {
        // SAFETY: the descriptor is owned here after a successful socket call.
        let fd = unsafe {
            libc::socket(
                libc::AF_NETLINK,
                libc::SOCK_RAW | libc::SOCK_CLOEXEC | libc::SOCK_NONBLOCK,
                libc::NETLINK_ROUTE,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let fd = unsafe { OwnedFd::from_raw_fd(fd) };
        // SAFETY: sockaddr_nl is a C struct with a zero-initialized padding field.
        let mut address: libc::sockaddr_nl = unsafe { std::mem::zeroed() };
        address.nl_family = libc::AF_NETLINK as libc::sa_family_t;
        address.nl_groups = (libc::RTMGRP_LINK | libc::RTMGRP_IPV4_IFADDR) as u32;
        let result = unsafe {
            libc::bind(
                fd.as_raw_fd(),
                (&raw const address).cast(),
                std::mem::size_of_val(&address) as libc::socklen_t,
            )
        };
        if result != 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: OwnedFd keeps the same valid descriptor until AsyncFd drops it.
        Ok(Self(unsafe { AsyncFd::register(fd)? }))
    }

    pub async fn changed(&self) -> io::Result<()> {
        let mut bytes = [0u8; 4096];
        loop {
            let mut ready = self.0.readable().await?;
            match ready.try_io(|fd| {
                // SAFETY: the buffer is writable for its full length; fd is held.
                let result = unsafe {
                    libc::recv(fd.as_raw_fd(), bytes.as_mut_ptr().cast(), bytes.len(), 0)
                };
                if result < 0 {
                    let error = io::Error::last_os_error();
                    if error.raw_os_error() != Some(libc::ENOBUFS) {
                        return Err(error);
                    }
                }
                // The payload is unnecessary. Resnapshot interfaces even on overflow.
                Ok(())
            }) {
                Ok(result) => return result,
                Err(_) => continue,
            }
        }
    }
}

#[derive(Default)]
pub(super) struct Rate(HashMap<Ipv4Addr, VecDeque<Instant>>);
impl Rate {
    pub fn allow(&mut self, ip: Ipv4Addr, now: Instant) -> bool {
        if self.0.len() >= RATE_IPS && !self.0.contains_key(&ip) {
            self.0.retain(|_, times| {
                times
                    .back()
                    .is_some_and(|last| now.duration_since(*last) < RATE_WINDOW)
            });
            if self.0.len() >= RATE_IPS {
                return false;
            }
        }
        let times = self.0.entry(ip).or_default();
        while times
            .front()
            .is_some_and(|old| now.duration_since(*old) >= RATE_WINDOW)
        {
            times.pop_front();
        }
        if times.len() >= PER_SECOND {
            return false;
        }
        times.push_back(now);
        true
    }
}

struct Peer {
    target: LocalSend,
    deadline: Instant,
    proven: bool,
}

#[derive(Default)]
pub(super) struct Peers {
    by_fingerprint: BTreeMap<String, Peer>,
    http_only: HashMap<String, Instant>,
}
impl Peers {
    pub fn announcement(bytes: &[u8]) -> Option<Announcement> {
        let mut announcement = model::parse::<Announcement>(bytes, DATAGRAM_BYTES)?;
        announcement.device.validate().then_some(announcement)
    }

    pub fn record(
        &mut self,
        ip: Ipv4Addr,
        peer: Device,
        proven: bool,
        own: &str,
        now: Instant,
    ) -> bool {
        if peer.fingerprint == own {
            return false;
        }
        if peer.protocol == "http" {
            self.http_only
                .retain(|_, last| now.duration_since(*last) < PEER_LIFETIME);
            if (self.http_only.len() < MAX_NEARBY || self.http_only.contains_key(&peer.fingerprint))
                && self.http_only.insert(peer.fingerprint, now).is_none()
            {
                tracing::debug!(%ip, "Ignoring HTTP-only LocalSend peer");
            }
            return false;
        }
        let target = LocalSend {
            name: super::super::info::peer_string("device-name", &peer.alias),
            kind: peer.kind(),
            address: SocketAddrV4::new(ip, peer.port),
            fingerprint: peer.fingerprint,
        };
        self.record_target(target, proven, now)
    }

    pub fn prove(&mut self, mut target: LocalSend, now: Instant) -> bool {
        if let Some(entry) = self.by_fingerprint.get(&target.fingerprint) {
            if entry.target.address == target.address {
                target = entry.target.clone();
            } else if entry.proven {
                // A register initiated before a proven peer moved can finish later.
                return false;
            }
        }
        self.record_target(target, true, now)
    }

    fn record_target(&mut self, target: LocalSend, proven: bool, now: Instant) -> bool {
        let Some(deadline) = now.checked_add(PEER_LIFETIME) else {
            return false;
        };
        let key = target.fingerprint.clone();
        if let Some(entry) = self.by_fingerprint.get_mut(&key) {
            if entry.proven && !proven {
                if entry.target.address == target.address {
                    entry.deadline = deadline;
                }
                return false;
            }
        }
        let previous = self
            .by_fingerprint
            .iter()
            .find(|(_, entry)| entry.target.address.ip() == target.address.ip());
        if self.by_fingerprint.len() >= MAX_NEARBY
            && previous.is_none()
            && !self.by_fingerprint.contains_key(&key)
        {
            return false;
        }
        if let Some((previous, entry)) = previous.filter(|(previous, _)| **previous != key) {
            if entry.proven && !proven {
                return false;
            }
            let previous = previous.clone();
            self.by_fingerprint.remove(&previous);
        }
        let changed = self
            .by_fingerprint
            .get(&key)
            .is_none_or(|entry| entry.target != target || entry.proven != proven);
        self.by_fingerprint.insert(
            key,
            Peer {
                target,
                deadline,
                proven,
            },
        );
        changed
    }

    pub fn clear(&mut self) {
        self.by_fingerprint.clear();
    }
    pub fn deadline(&self) -> Option<Instant> {
        self.by_fingerprint.values().map(|peer| peer.deadline).min()
    }
    pub fn expire(&mut self, now: Instant) -> bool {
        let before = self.by_fingerprint.len();
        self.by_fingerprint.retain(|_, peer| peer.deadline > now);
        self.by_fingerprint.len() != before
    }
    pub fn targets(&self) -> BTreeMap<String, LocalSend> {
        let mut targets = BTreeMap::new();
        for proven in [true, false] {
            for peer in self
                .by_fingerprint
                .values()
                .filter(|peer| peer.proven == proven)
            {
                if let Some(prefix) = peer.target.fingerprint.get(..16) {
                    targets
                        .entry(format!("ls-{prefix}"))
                        .or_insert_with(|| peer.target.clone());
                }
            }
        }
        targets
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connection_candidates_must_come_from_a_local_subnet() {
        let local = Ipv4Addr::new(10, 99, 0, 1);
        let interfaces = [LanInterface::from_prefix("test".into(), local, 24).unwrap()];
        let group = SocketAddrV4::new(Ipv4Addr::new(224, 0, 0, 167), 53317);
        assert!(on_subnet(&interfaces, group, Ipv4Addr::new(10, 99, 0, 2)));
        for invalid in [
            Ipv4Addr::LOCALHOST,
            Ipv4Addr::new(10, 99, 0, 255),
            Ipv4Addr::new(10, 99, 1, 2),
        ] {
            assert!(!on_subnet(&interfaces, group, invalid));
        }
    }

    #[test]
    fn discovery_rate_is_a_rolling_window_with_bounded_ip_storage() {
        let mut rate = Rate::default();
        let now = Instant::now();
        let ip = Ipv4Addr::new(10, 1, 0, 1);
        for _ in 0..PER_SECOND {
            assert!(rate.allow(ip, now));
        }
        assert!(!rate.allow(ip, now + Duration::from_millis(999)));
        assert!(rate.allow(ip, now + RATE_WINDOW));
        for n in 0..RATE_IPS.saturating_sub(1) {
            assert!(rate.allow(Ipv4Addr::new(10, 2, 0, n as u8), now));
        }
        let other = Ipv4Addr::new(10, 3, 0, 1);
        assert!(!rate.allow(other, now));
        assert!(rate.allow(other, now + RATE_WINDOW));
        assert!(rate.0.len() <= RATE_IPS);
    }

    #[test]
    fn discovery_bounds_datagrams_peers_and_lifetime() {
        let now = Instant::now();
        let ip = Ipv4Addr::new(10, 99, 0, 2);
        let peer_ip = |n: usize| Ipv4Addr::new(10, 99, 0, n as u8 + 2);
        let mut peers = Peers::default();
        let own = "FF".repeat(32);
        let announcement = |last: usize| Announcement {
            device: Device::local(
                "Device".into(),
                format!("{last:016X}{}", "A".repeat(48)),
                1234,
            ),
            announce: false,
        };
        assert!(!peers.record(
            ip,
            Device::local("Own".into(), own.clone(), 1234),
            false,
            &own,
            now
        ));
        for n in 0..MAX_NEARBY {
            let bytes = serde_json::to_vec(&announcement(n)).unwrap();
            let device = Peers::announcement(&bytes).unwrap().device;
            assert!(peers.record(peer_ip(n), device, false, &own, now));
        }
        assert!(!peers.record(
            peer_ip(MAX_NEARBY),
            announcement(MAX_NEARBY).device,
            false,
            &own,
            now
        ));
        assert_eq!(peers.targets().len(), MAX_NEARBY);
        assert!(!peers.record(
            peer_ip(1),
            announcement(1).device,
            false,
            &own,
            now + Duration::from_secs(10)
        ));
        assert!(peers.record(ip, announcement(MAX_NEARBY).device, false, &own, now));
        assert_eq!(peers.targets().len(), MAX_NEARBY);
        peers.expire(now + PEER_LIFETIME);
        assert_eq!(
            peers.targets().keys().collect::<Vec<_>>(),
            ["ls-0000000000000001"]
        );

        let mut bytes = serde_json::to_vec(&announcement(1)).unwrap();
        bytes.resize(DATAGRAM_BYTES, b' ');
        assert!(Peers::announcement(&bytes).is_some());
        bytes.push(b' ');
        assert!(Peers::announcement(&bytes).is_none());
    }

    #[test]
    fn http_only_peers_are_ignored_and_repeat_announcements_are_deduplicated() {
        let mut peers = Peers::default();
        let now = Instant::now();
        let ip = Ipv4Addr::new(10, 99, 0, 2);
        let own = "FF".repeat(32);
        let https = Device::local("HTTPS".into(), "AB".repeat(32), 1234);
        let mut http = Device::local("HTTP".into(), "http-only-peer".into(), 1234);
        http.protocol = "http".into();

        assert!(!peers.record(ip, http.clone(), false, &own, now));
        assert!(peers.targets().is_empty());
        assert!(peers.deadline().is_none());
        assert!(peers.record(ip, https, false, &own, now));
        let refreshed = now + Duration::from_secs(1);
        assert!(!peers.record(ip, http, false, &own, refreshed));
        assert_eq!(
            peers.http_only,
            HashMap::from([("http-only-peer".into(), refreshed)])
        );
        assert_eq!(
            peers.targets().keys().collect::<Vec<_>>(),
            ["ls-ABABABABABABABAB"]
        );
    }

    #[test]
    fn newest_announcement_replaces_the_peer_at_its_source_ip() {
        let mut peers = Peers::default();
        let now = Instant::now();
        let ip = Ipv4Addr::new(10, 99, 0, 2);
        let own = "FF".repeat(32);
        for octet in 0..64 {
            let pin = format!("{octet:02X}").repeat(32);
            let peer = Device::local("Newest".into(), pin, 1234);
            assert!(peers.record(ip, peer, false, &own, now));
        }
        assert_eq!(
            peers.targets().keys().collect::<Vec<_>>(),
            ["ls-3F3F3F3F3F3F3F3F"]
        );
    }

    #[test]
    fn unproven_announcements_cannot_replace_a_proven_peer() {
        let mut peers = Peers::default();
        let now = Instant::now();
        let ip = Ipv4Addr::new(10, 99, 0, 2);
        let other = Ipv4Addr::new(10, 99, 0, 3);
        let own = "FF".repeat(32);
        let peer = Device::local("Proven".into(), "AB".repeat(32), 1234);
        assert!(peers.record(ip, peer.clone(), true, &own, now));
        let targets = peers.targets();
        let later = now + Duration::from_secs(10);
        let mut announcement = Announcement {
            device: peer,
            announce: true,
        };
        announcement.device.alias = "Unproven".into();
        let wire = serde_json::to_vec(&announcement).unwrap();
        let device = Peers::announcement(&wire).unwrap().device;
        assert!(!peers.record(other, device.clone(), false, &own, later));
        announcement.device.port = 4321;
        assert!(!peers.record(ip, announcement.device, false, &own, later));
        assert_eq!(peers.deadline(), Some(now + PEER_LIFETIME));
        assert!(!peers.record(ip, device, false, &own, later));
        assert_eq!(peers.deadline(), Some(later + PEER_LIFETIME));
        assert!(peers.targets() == targets);
    }

    #[test]
    fn pinned_registration_wins_a_row_tie() {
        let mut peers = Peers::default();
        let now = Instant::now();
        let own = "FF".repeat(32);
        let ip = Ipv4Addr::new(10, 99, 0, 2);
        let other = Ipv4Addr::new(10, 99, 0, 3);
        let peer = Device::local("Pinned".into(), "AB".repeat(32), 1234);
        assert!(peers.record(ip, peer.clone(), false, &own, now));
        let target = peers.targets().into_values().next().unwrap();
        assert!(peers.record(other, peer, false, &own, now));
        assert!(peers.prove(target.clone(), now));

        let fingerprint = format!("{}{}", "AB".repeat(8), "00".repeat(24));
        let unproven = Device::local("Unproven".into(), fingerprint, 1234);
        assert!(!peers.record(ip, unproven.clone(), false, &own, now));
        assert!(peers.record(other, unproven, false, &own, now));
        assert!(peers.targets().into_values().eq([target]));
    }
}
