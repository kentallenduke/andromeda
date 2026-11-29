//! One endpoint's paused replacement channel. The session keeps its assemblers
//! and, unless the Direct offer disables encryption, its crypto across the switch.
//! Protocol facts (Nearby 770a030, read-only reference): bwu_manager.cc:870
//! (pause), :1190-1246 (introduction/conditional ACK), :1414-1520 (drain and
//! plaintext teardown); endpoint_channel_manager.cc:247 (shared context),
//! base_endpoint_channel.cc:185 (pause precedes encryption).
use super::{
    lan_offer::Proposal,
    link_close::{CloseLog, Reason},
    session::Reader,
    wifi_direct, Result,
};
use andromeda_connect_quickshare::{self as qs, bwu, proto::location_nearby_connections as n};
use prost::Message;
use socket2::SockRef;
use std::{
    collections::{HashMap, HashSet},
    ffi::CStr,
    future::Future,
    io,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    path::Path,
    pin::Pin,
    task::{Context, Poll},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite, AsyncWriteExt, ReadBuf, ReadHalf, WriteHalf},
    net::{TcpSocket, TcpStream},
    time::Instant,
};

pub(super) const MIN_PROPOSAL_BYTES: u64 = 1024 * 1024;

pub(super) struct LanInterface {
    pub name: String,
    pub address: Ipv4Addr,
    mask: u32,
}

impl LanInterface {
    pub fn from_prefix(name: String, address: Ipv4Addr, prefix: u32) -> Option<Self> {
        (1..=32).contains(&prefix).then(|| Self {
            name,
            address,
            mask: u32::MAX << 32u32.saturating_sub(prefix),
        })
    }

    pub fn contains(&self, ip: Ipv4Addr) -> bool {
        let ip = u32::from(ip);
        let network = u32::from(self.address) & self.mask;
        let host_mask = !self.mask;
        self.mask != 0
            && ip & self.mask == network
            && (host_mask <= 1 || (ip != network && ip != (network | host_mask)))
    }
}

fn lan_device(name: &str, kind: Option<u32>, physical: impl FnOnce() -> bool) -> bool {
    if matches!(
        name,
        wifi_direct::station::INTERFACE | wifi_direct::station::CONTROLLER
    ) || [
        "tun",
        "tap",
        "wg",
        "wireguard",
        "docker",
        "br-",
        "virbr",
        "veth",
        "podman",
        "lxc",
        "p2p-",
    ]
    .iter()
    .any(|prefix| name.starts_with(prefix))
    {
        return false;
    }
    match kind {
        Some(1 | 2) => true, // NM_DEVICE_TYPE_ETHERNET / WIFI
        // Unknown or generic. Predictable Ethernet/Wi-Fi names are only useful
        // as a fallback when sysfs also identifies a hardware-backed interface.
        None | Some(0 | 14) => {
            ["en", "eth", "wl"]
                .iter()
                .any(|prefix| name.starts_with(prefix))
                && physical()
        }
        Some(_) => false,
    }
}

fn lan_interfaces(
    interfaces: Vec<LanInterface>,
    types: &HashMap<String, u32>,
    physical: impl Fn(&str) -> bool,
) -> Vec<LanInterface> {
    interfaces
        .into_iter()
        .filter(|interface| {
            let name = interface.name.as_str();
            lan_device(name, types.get(name).copied(), || physical(name))
        })
        .collect()
}

fn eligible_interfaces(
    active: Vec<LanInterface>,
    types: &HashMap<String, u32>,
) -> Vec<LanInterface> {
    lan_interfaces(active, types, |name| {
        Path::new("/sys/class/net")
            .join(name)
            .join("device")
            .exists()
    })
}

pub(super) async fn active_lan_interfaces() -> io::Result<Vec<LanInterface>> {
    let types = wifi_direct::device_types().await;
    Ok(eligible_interfaces(active_ipv4_interfaces()?, &types))
}

pub(super) fn active_ipv4_interfaces() -> io::Result<Vec<LanInterface>> {
    Ok(interfaces()?.1)
}

pub(super) fn local_addresses() -> io::Result<HashSet<IpAddr>> {
    Ok(interfaces()?.0)
}

pub(super) fn interfaces() -> io::Result<(HashSet<IpAddr>, Vec<LanInterface>)> {
    let mut head = std::ptr::null_mut();
    // SAFETY: getifaddrs initializes head on success. Its list and address
    // pointers and interface names remain valid until freeifaddrs. The family
    // selects the sockaddr type and the address and netmask share a family.
    unsafe {
        if libc::getifaddrs(&mut head) != 0 {
            return Err(io::Error::last_os_error());
        }
        let mut addresses = HashSet::new();
        let mut active_ipv4 = Vec::new();
        let mut current = head;
        while let Some(interface) = current.as_ref() {
            current = interface.ifa_next;
            let broadcast = interface.ifa_flags & libc::IFF_BROADCAST as u32 != 0;
            let active = (libc::IFF_UP | libc::IFF_RUNNING) as u32;
            if broadcast && interface.ifa_flags & active == active {
                if let Some(address) = interface.ifa_addr.as_ref() {
                    if i32::from(address.sa_family) == libc::AF_INET
                        && !interface.ifa_netmask.is_null()
                    {
                        let address = &*interface.ifa_addr.cast::<libc::sockaddr_in>();
                        let mask = &*interface.ifa_netmask.cast::<libc::sockaddr_in>();
                        if let Ok(name) = CStr::from_ptr(interface.ifa_name).to_str() {
                            active_ipv4.push(LanInterface {
                                name: name.to_owned(),
                                address: Ipv4Addr::from(address.sin_addr.s_addr.to_ne_bytes()),
                                mask: u32::from_be(mask.sin_addr.s_addr),
                            });
                        }
                    }
                }
            }
            for address in [
                interface.ifa_addr,
                if broadcast {
                    interface.ifa_ifu
                } else {
                    std::ptr::null_mut()
                },
            ] {
                if let Some(address) = address.as_ref() {
                    let ip = match i32::from(address.sa_family) {
                        libc::AF_INET => {
                            let address =
                                &*(address as *const libc::sockaddr).cast::<libc::sockaddr_in>();
                            if broadcast && !interface.ifa_netmask.is_null() {
                                let mask = &*interface.ifa_netmask.cast::<libc::sockaddr_in>();
                                // IFA_BROADCAST may be unset; also exclude the
                                // directed broadcast implied by the subnet mask.
                                addresses.insert(IpAddr::V4(Ipv4Addr::from(
                                    (address.sin_addr.s_addr | !mask.sin_addr.s_addr).to_ne_bytes(),
                                )));
                            }
                            IpAddr::V4(Ipv4Addr::from(address.sin_addr.s_addr.to_ne_bytes()))
                        }
                        libc::AF_INET6 => {
                            let address =
                                &*(address as *const libc::sockaddr).cast::<libc::sockaddr_in6>();
                            IpAddr::V6(Ipv6Addr::from(address.sin6_addr.s6_addr))
                        }
                        _ => continue,
                    };
                    addresses.insert(bwu::normalize_ip(ip));
                }
            }
        }
        libc::freeifaddrs(head);
        Ok((addresses, active_ipv4))
    }
}
pub(super) trait Replacement: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Replacement for T {}
pub(super) type NextSocket = Box<dyn Replacement>;

pub(super) enum Transport<S> {
    Base(S),
    Upgraded { socket: NextSocket, close: CloseLog },
}
impl<S: AsyncRead + Unpin> AsyncRead for Transport<S> {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Self::Base(socket) => Pin::new(socket).poll_read(cx, buf),
            Self::Upgraded { socket, .. } => Pin::new(socket).poll_read(cx, buf),
        }
    }
}
impl<S: AsyncWrite + Unpin> AsyncWrite for Transport<S> {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        match self.get_mut() {
            Self::Base(socket) => Pin::new(socket).poll_write(cx, bytes),
            Self::Upgraded { socket, close } => {
                let result = Pin::new(socket).poll_write(cx, bytes);
                if matches!(result, Poll::Ready(Err(_)))
                    || (matches!(result, Poll::Ready(Ok(0))) && !bytes.is_empty())
                {
                    close.cause.record(Reason::WriteError);
                }
                result
            }
        }
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Self::Base(socket) => Pin::new(socket).poll_flush(cx),
            Self::Upgraded { socket, .. } => Pin::new(socket).poll_flush(cx),
        }
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Self::Base(socket) => Pin::new(socket).poll_shutdown(cx),
            Self::Upgraded { socket, .. } => Pin::new(socket).poll_shutdown(cx),
        }
    }
}
pub(super) struct Prepared {
    pub reader: Reader<ReadHalf<NextSocket>>,
    pub writer: WriteHalf<NextSocket>,
    pub plaintext: bool,
}
pub(super) type Preparation = Pin<Box<dyn Future<Output = Result<Prepared>> + Send>>;
#[derive(PartialEq, Eq)]
pub(super) enum Stage {
    Preparing,
    Barrier,
    Draining,
    Disconnecting,
    Closing,
}
pub(super) struct Upgrade {
    pub medium: &'static str,
    pub preparation: Option<Preparation>,
    // Credentials are retained only in the failure reply until setup succeeds
    // or the encrypted reply is queued on the original channel.
    pub failure: Option<n::OfflineFrame>,
    pub proposal: Option<Box<Proposal>>,
    pub next: Option<Prepared>,
    pub stage: Stage,
    pub last: bool,
    pub safe: bool,
    pub deadline: Option<Instant>,
}
impl Upgrade {
    pub fn new(
        offer: bwu::LanOffer,
        failure: n::OfflineFrame,
        id: [u8; 4],
        peer: Option<IpAddr>,
    ) -> Self {
        Self::preparing("wifi-lan", Box::pin(prepare(offer, id, peer)), failure)
    }

    pub fn preparing(
        medium: &'static str,
        preparation: Preparation,
        failure: n::OfflineFrame,
    ) -> Self {
        Self::with_preparation(medium, preparation, Some(failure), None)
    }

    pub fn proposing(proposal: Proposal, preparation: Preparation) -> Self {
        let medium = match proposal.medium() {
            n::bandwidth_upgrade_negotiation_frame::upgrade_path_info::Medium::WifiHotspot => {
                "wifi-hotspot"
            }
            _ => "wifi-lan",
        };
        Self::with_preparation(medium, preparation, None, Some(proposal))
    }

    fn with_preparation(
        medium: &'static str,
        preparation: Preparation,
        failure: Option<n::OfflineFrame>,
        proposal: Option<Proposal>,
    ) -> Self {
        Self {
            medium,
            preparation: Some(preparation),
            failure,
            proposal: proposal.map(Box::new),
            next: None,
            stage: Stage::Preparing,
            last: false,
            safe: false,
            deadline: None,
        }
    }
}
async fn prepare(offer: bwu::LanOffer, id: [u8; 4], peer: Option<IpAddr>) -> Result<Prepared> {
    let types = if peer.is_none() {
        Some(wifi_direct::device_types().await)
    } else {
        None
    };
    let (local, active) = interfaces()?;
    let interfaces = types.map(|types| eligible_interfaces(active, &types));
    let interfaces = interfaces.as_deref();
    let offer = offer.restrict(peer, &local, |ip| {
        interfaces.is_some_and(|interfaces| interfaces.iter().any(|nic| nic.contains(ip)))
    })?;
    for (candidate, interface) in lan_attempts(offer.candidates, interfaces) {
        // Each interface counts as a separate attempt and gets up to two seconds.
        let connect = async {
            let Some(interface) = interface else {
                return TcpStream::connect(candidate).await;
            };
            let socket = TcpSocket::new_v4()?;
            // A more specific VPN route may overlap the allowed IPv4 subnet.
            SockRef::from(&socket).bind_device(Some(interface.name.as_bytes()))?;
            socket.bind((interface.address, 0).into())?;
            socket.connect(candidate).await
        };
        if let Ok(Ok(socket)) = tokio::time::timeout(Duration::from_secs(2), connect).await {
            return introduce(Box::new(socket), offer.ack, id, false).await;
        }
    }
    Err("LAN upgrade connect failed".into())
}

fn lan_attempts(
    candidates: Vec<SocketAddr>,
    interfaces: Option<&[LanInterface]>,
) -> impl Iterator<Item = (SocketAddr, Option<&LanInterface>)> {
    candidates
        .into_iter()
        .flat_map(move |candidate| {
            let unbound = interfaces.is_none().then_some((candidate, None));
            let bound = interfaces.into_iter().flatten().filter_map(move |nic| {
                let IpAddr::V4(ip) = bwu::normalize_ip(candidate.ip()) else {
                    return None;
                };
                nic.contains(ip)
                    .then_some((SocketAddr::from((ip, candidate.port())), Some(nic)))
            });
            unbound.into_iter().chain(bound)
        })
        .take(bwu::MAX_ATTEMPTS)
}
pub(super) async fn introduce(
    socket: NextSocket,
    ack: bool,
    id: [u8; 4],
    plaintext: bool,
) -> Result<Prepared> {
    let (reader, mut writer) = tokio::io::split(socket);
    let mut reader = Reader::new(reader);
    let intro = qs::framing::encode(&bwu::introduction_with_mode(id, plaintext)?.encode_to_vec())?;
    tokio::time::timeout(Duration::from_secs(5), writer.write_all(&intro)).await??;
    if ack {
        let ack = tokio::time::timeout(
            Duration::from_secs(5),
            reader.next(qs::framing::MAX_CLEARTEXT_FRAME),
        )
        .await??;
        bwu::parse_ack(&ack)?;
    }
    Ok(Prepared {
        reader,
        writer,
        plaintext,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn upgraded_write_records_failure_and_preserves_the_first_cause() {
        let (socket, peer) = tokio::io::duplex(1);
        drop(peer);
        let full = || Box::new(io::Cursor::new(Box::<[u8]>::default())) as NextSocket;
        for (socket, error, prior) in [
            (
                Box::new(socket) as NextSocket,
                io::ErrorKind::BrokenPipe,
                None,
            ),
            (full(), io::ErrorKind::WriteZero, None),
            (full(), io::ErrorKind::WriteZero, Some(Reason::ReadError)),
        ] {
            let close = CloseLog::new("wifi-direct");
            let cause = close.cause.clone();
            let mut transport = Transport::<tokio::io::Empty>::Upgraded { socket, close };
            if error == io::ErrorKind::WriteZero {
                assert_eq!(transport.write(b"").await.unwrap(), 0);
                assert_eq!(cause.reason(), Reason::Cancelled);
            }
            if let Some(reason) = prior {
                cause.record(reason);
            }
            assert_eq!(transport.write_all(b"x").await.unwrap_err().kind(), error);
            cause.record(Reason::SessionError("io"));
            assert_eq!(cause.reason(), prior.unwrap_or(Reason::WriteError));
        }
    }

    fn interface(name: &str, address: &str) -> LanInterface {
        LanInterface {
            name: name.into(),
            address: address.parse().unwrap(),
            mask: 0xffff_ff00,
        }
    }

    #[test]
    fn bluetooth_lan_attempts_try_both_matching_interfaces_within_the_budget() {
        let interfaces = [
            interface("wlan0", "192.168.1.10"),
            interface("eth0", "192.168.2.10"),
            interface("eth1", "192.168.1.20"),
        ];
        let ip = Ipv4Addr::new(192, 168, 1, 11);
        let candidates = std::iter::once(SocketAddr::from((ip.to_ipv6_mapped(), 1234)))
            .chain((1235..1240).map(|port| SocketAddr::from((ip, port))))
            .collect();
        let attempts: Vec<_> = lan_attempts(candidates, Some(&interfaces))
            .map(|(addr, nic)| (addr, nic.unwrap().name.as_str()))
            .collect();
        let expected: Vec<_> = (1234..1238)
            .flat_map(|port| {
                let addr = SocketAddr::from((ip, port));
                [(addr, "wlan0"), (addr, "eth1")]
            })
            .collect();
        assert_eq!(attempts, expected);
    }

    #[test]
    fn bluetooth_lan_candidates_require_an_active_ethernet_or_wifi_subnet() {
        let active = vec![
            interface("office", "192.168.1.10"),
            interface("wlan0", "192.168.2.10"),
            interface("enp3s0", "192.168.3.10"),
            interface("office-vpn", "10.1.0.10"),
            interface("lab", "10.2.0.10"),
            interface("docker0", "10.3.0.10"),
            interface("eth9", "10.4.0.10"),
            interface("bwu-peer", "10.5.0.10"),
        ];
        let types = HashMap::from([
            ("office".into(), 1), // Ethernet with a custom name.
            ("wlan0".into(), 2),
            ("office-vpn".into(), 29), // WireGuard with a custom name.
            ("lab".into(), 13),        // Bridge with a custom name.
            ("bwu-peer".into(), 20),   // Veth with a custom name.
        ]);
        let local = active.iter().map(|nic| nic.address.into()).collect();
        let eligible = lan_interfaces(active, &types, |name| matches!(name, "enp3s0" | "docker0"));
        let offer = || bwu::LanOffer {
            ack: true,
            candidates: [
                "192.168.1.11:1234",
                "[::ffff:192.168.2.11]:1234",
                "192.168.3.11:1234",
                "192.168.1.10:1234", // Laptop's own address.
                "192.168.1.0:1234",
                "192.168.1.255:1234",
                "192.168.4.11:1234",
                "10.1.0.11:1234",
                "10.2.0.11:1234",
                "10.3.0.11:1234",
                "10.4.0.11:1234",
                "10.5.0.11:1234",
                "[fd00::1]:1234",
            ]
            .into_iter()
            .map(|addr| addr.parse().unwrap())
            .collect(),
        };
        let allowed = |interfaces: &[LanInterface]| {
            offer().restrict(None, &local, |ip| {
                interfaces.iter().any(|interface| interface.contains(ip))
            })
        };
        assert_eq!(
            allowed(&eligible).unwrap().candidates,
            offer().candidates[..3]
        );
        assert!(allowed(&[]).is_err());
        for name in [
            "tun0",
            "wg0",
            "wireguard0",
            "docker0",
            "br-test",
            "virbr0",
            "veth0",
            "podman0",
            "lxcbr0",
            "p2p-test",
        ] {
            assert!(!lan_device(name, Some(1), || true), "{name}");
        }
    }
}
