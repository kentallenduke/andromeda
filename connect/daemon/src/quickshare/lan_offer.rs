//! A session-local WIFI_LAN offer on an accepted Bluetooth receive.
use super::{
    bind_share_port,
    session::Reader,
    upgrade::{
        active_lan_interfaces, LanInterface, NextSocket, Preparation, Prepared, MIN_PROPOSAL_BYTES,
    },
    Result,
};
use andromeda_connect_quickshare::{bwu, framing, proto::location_nearby_connections as n};
use n::{
    bandwidth_upgrade_negotiation_frame::{upgrade_path_info::Medium, EventType, UpgradePathInfo},
    connection_request_frame::Medium as RequestMedium,
};
use prost::Message;
use socket2::SockRef;
use std::{
    collections::HashSet,
    future::{poll_fn, Future},
    io,
    net::SocketAddr,
    pin::Pin,
    sync::{Arc, Mutex},
    task::Poll,
    time::Duration,
};
use tokio::{
    io::{AsyncWrite, AsyncWriteExt},
    net::{TcpListener, TcpSocket},
    sync::oneshot,
    task::JoinSet,
    time::{self, Instant, Sleep},
};

const MAX_ADDRESSES: usize = 4;
const MAX_SOCKETS: usize = 4;
const INTRO_TIMEOUT: Duration = Duration::from_secs(15);
const FRAME_TIMEOUT: Duration = Duration::from_secs(5);
type Opening = Pin<Box<dyn Future<Output = io::Result<Option<Listeners>>> + Send>>;

pub(super) struct Offers {
    pub peer_id: String,
    remaining: u64,
    attempts: usize,
    next: Option<Pin<Box<Sleep>>>,
    opening: Option<Opening>,
}

impl Offers {
    pub fn from_request(request: &n::ConnectionRequestFrame) -> Option<Self> {
        let mut mediums = Vec::new();
        for name in request.mediums.iter().map(|&value| {
            RequestMedium::try_from(value)
                .unwrap_or(RequestMedium::UnknownMedium)
                .as_str_name()
        }) {
            if !mediums.contains(&name) {
                mediums.push(name);
            }
        }
        let role = request.medium_metadata.as_ref().and_then(|m| m.medium_role);
        let mut roles = Vec::new();
        if role.is_some_and(|role| role.support_wifi_direct_group_owner()) {
            roles.push("support_wifi_direct_group_owner");
        }
        if role.is_some_and(|role| role.support_wifi_direct_group_client()) {
            roles.push("support_wifi_direct_group_client");
        }
        tracing::info!(
            "quick share: peer mediums [{}] medium_role [{}]",
            mediums.join(", "),
            roles.join(", ")
        );

        let peer_id = request.endpoint_id.as_ref().filter(|id| !id.is_empty())?;
        request
            .mediums
            .contains(&RequestMedium::WifiLan.into())
            .then(|| Self {
                peer_id: peer_id.clone(),
                remaining: 0,
                attempts: 0,
                next: None,
                opening: None,
            })
    }

    pub fn start(&mut self, remaining: u64) {
        self.remaining = remaining;
        self.next =
            (remaining >= MIN_PROPOSAL_BYTES).then(|| Box::pin(time::sleep(Duration::ZERO)));
    }

    pub fn scheduled(&self) -> bool {
        self.next.is_some()
    }

    pub fn first_scheduled(&self) -> bool {
        self.attempts == 0 && self.scheduled()
    }

    pub fn first_attempt(&self) -> bool {
        self.attempts == 1
    }

    pub fn received(&mut self, bytes: u64) {
        self.remaining = self.remaining.saturating_sub(bytes);
        if self.remaining < MIN_PROPOSAL_BYTES {
            self.next = None;
            self.opening = None;
        }
    }

    pub async fn open_next(&mut self) -> io::Result<Option<Listeners>> {
        let Some(next) = &mut self.next else {
            return std::future::pending().await;
        };
        next.as_mut().await;
        let result = self
            .opening
            .get_or_insert_with(|| Box::pin(Listeners::open()))
            .await;
        self.next = None;
        self.opening = None;
        if !matches!(result, Ok(None)) {
            self.attempts = self.attempts.saturating_add(1);
        }
        result
    }

    pub fn failed(&mut self, failure: Failure) {
        tracing::info!("quick share: upgrade result WIFI_LAN {}", failure.reason);
        if self.remaining >= MIN_PROPOSAL_BYTES {
            let retry = match self.attempts {
                1 => failure.at.checked_add(Duration::from_secs(10)),
                2 => failure.at.checked_add(Duration::from_secs(30)),
                _ => None,
            };
            self.next = retry.map(|at| Box::pin(time::sleep_until(at)));
        }
    }

    #[cfg(test)]
    pub fn mock_listener_failure(&mut self) {
        self.opening = Some(Box::pin(async {
            Err(io::Error::other("mock listener failure"))
        }));
    }
}

#[derive(Debug)]
pub(super) struct Failure {
    reason: &'static str,
    at: Instant,
}
impl Failure {
    pub fn refused() -> Self {
        Self {
            reason: "refused",
            at: Instant::now(),
        }
    }
}
impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.reason)
    }
}
impl std::error::Error for Failure {}

pub(super) struct Proposal {
    path: UpgradePathInfo,
    sent: Option<oneshot::Sender<Instant>>,
    ack: Arc<Mutex<IntroductionAck>>,
}

enum IntroductionAck {
    Pending,
    Written,
    Abandoned,
}

impl Proposal {
    pub fn new(path: UpgradePathInfo, sent: oneshot::Sender<Instant>) -> Self {
        Self {
            path,
            sent: Some(sent),
            ack: Arc::new(Mutex::new(IntroductionAck::Pending)),
        }
    }

    pub fn frame(&self) -> n::OfflineFrame {
        bwu::negotiation(EventType::UpgradePathAvailable, Some(self.path.clone()))
    }

    pub fn written(&mut self) {
        if let Some(sent) = self.sent.take() {
            let medium = self.medium().as_str_name();
            tracing::info!("quick share: upgrade proposed {medium}");
            let timeout = if self.medium() == Medium::WifiHotspot {
                super::hotspot::INTRO_TIMEOUT
            } else {
                INTRO_TIMEOUT
            };
            let now = Instant::now();
            let _ = sent.send(now.checked_add(timeout).unwrap_or(now));
        }
    }

    pub fn medium(&self) -> Medium {
        self.path.medium()
    }

    pub fn abandon_before_ack(&self) -> bool {
        let Ok(mut ack) = self.ack.lock() else {
            return false;
        };
        if matches!(*ack, IntroductionAck::Written) {
            return false;
        }
        *ack = IntroductionAck::Abandoned;
        true
    }

    #[cfg(test)]
    pub async fn write_test_ack(&self) -> Result<()> {
        write_introduction_ack(&mut tokio::io::sink(), &self.ack).await
    }

    pub fn was_refused(&self, path: Option<&UpgradePathInfo>) -> bool {
        self.sent.is_none()
            && path.is_none_or(|path| {
                path.medium
                    .is_none_or(|medium| medium == self.medium() as i32)
                    && match self.medium() {
                        Medium::WifiHotspot => {
                            path.wifi_hotspot_credentials
                                .as_ref()
                                .is_none_or(|credentials| {
                                    self.path.wifi_hotspot_credentials.as_ref() == Some(credentials)
                                })
                        }
                        _ => path.wifi_lan_socket.as_ref().is_none_or(|socket| {
                            self.path.wifi_lan_socket.as_ref() == Some(socket)
                        }),
                    }
            })
    }
}

pub(super) struct Listeners(Vec<(TcpListener, LanInterface)>);
impl Listeners {
    async fn open() -> io::Result<Option<Self>> {
        let mut listeners = Vec::new();
        let mut addresses = HashSet::new();
        for nic in eligible_interfaces().await? {
            if !addresses.insert(nic.address) {
                continue;
            }
            listeners.push((bind(&nic)?, nic));
            if listeners.len() == MAX_ADDRESSES {
                break;
            }
        }
        Ok((!listeners.is_empty()).then_some(Self(listeners)))
    }

    pub fn single(nic: LanInterface) -> io::Result<(Self, u16)> {
        let listener = bind(&nic)?;
        let port = listener.local_addr()?.port();
        Ok((Self(vec![(listener, nic)]), port))
    }

    pub fn propose_lan(self, peer_id: String) -> io::Result<(Proposal, Preparation)> {
        let addresses = self
            .0
            .iter()
            .map(|(listener, _)| match listener.local_addr()? {
                SocketAddr::V4(address) => Ok(address),
                _ => Err(io::Error::other("expected IPv4 listener")),
            })
            .collect::<io::Result<Vec<_>>>()?;
        let path =
            bwu::lan_path(&addresses).ok_or_else(|| io::Error::other("missing LAN listener"))?;
        Ok(self.propose(path, peer_id))
    }

    pub fn propose(self, path: UpgradePathInfo, peer_id: String) -> (Proposal, Preparation) {
        let (sent, written) = oneshot::channel();
        let proposal = Proposal::new(path, sent);
        let ack_state = Arc::clone(&proposal.ack);
        // The session owns the task through its JoinSet. Poll accepts and their
        // deadlines even while the receive loop waits on file I/O or D-Bus.
        let mut task = JoinSet::new();
        task.spawn(async move {
            let deadline = written.await?;
            let mut next = tokio::select! {
                biased;
                _ = time::sleep_until(deadline) => {
                    return Err(Failure {
                        reason: "timeout",
                        at: deadline,
                    }.into());
                },
                result = self.accept(&peer_id) => result.map_err(|_| Failure::refused())?,
            };
            write_introduction_ack(&mut next.writer, &ack_state).await?;
            Ok(next)
        });
        let preparation: Preparation = Box::pin(async move {
            task.join_next()
                .await
                .ok_or_else(Failure::refused)?
                .map_err(|_| Failure::refused())?
        });
        (proposal, preparation)
    }

    async fn accept(mut self, peer_id: &str) -> io::Result<Prepared> {
        let mut sockets = 0usize;
        let mut introductions: Vec<Preparation> = Vec::new();
        loop {
            tokio::select! {
                biased;
                (index, result) = poll_fn(|cx| {
                    for (index, introduction) in introductions.iter_mut().enumerate() {
                        if let Poll::Ready(result) = introduction.as_mut().poll(cx) {
                            return Poll::Ready((index, result));
                        }
                    }
                    Poll::Pending
                }), if !introductions.is_empty() => {
                    drop(introductions.swap_remove(index));
                    if let Ok(next) = result {
                        return Ok(next);
                    }
                }
                accepted = poll_fn(|cx| {
                    for (listener, nic) in &self.0 {
                        if let Poll::Ready(result) = listener.poll_accept(cx) {
                            return Poll::Ready(result.map(|(socket, remote)| (socket, remote, nic)));
                        }
                    }
                    Poll::Pending
                }) => {
                    let (socket, remote, nic) = accepted?;
                    if matches!(remote.ip(), std::net::IpAddr::V4(ip) if nic.contains(ip) && bwu::valid_v4(ip)) {
                        let peer_id = peer_id.to_owned();
                        introductions.push(Box::pin(read_introduction(Box::new(socket), peer_id)));
                    }
                    sockets = sockets.saturating_add(1);
                    if sockets == MAX_SOCKETS {
                        self.0.clear();
                    }
                }
            }
        }
    }
}

async fn write_introduction_ack(
    writer: &mut (impl AsyncWrite + Unpin),
    ack_state: &Mutex<IntroductionAck>,
) -> Result<()> {
    let ack = bwu::negotiation(EventType::ClientIntroductionAck, None);
    let frame = framing::encode(&ack.encode_to_vec())?;
    let write = writer.write_all(&frame);
    tokio::pin!(write);
    // Serialize each write poll with hotspot loss. The session can observe
    // the completed write before it sees the preparation task's result.
    time::timeout(
        FRAME_TIMEOUT,
        poll_fn(|cx| {
            let Ok(mut ack) = ack_state.lock() else {
                return Poll::Ready(Err(Failure::refused()));
            };
            if matches!(*ack, IntroductionAck::Abandoned) {
                return Poll::Ready(Err(Failure::refused()));
            }
            write.as_mut().poll(cx).map(|result| {
                result.map_err(|_| Failure::refused())?;
                *ack = IntroductionAck::Written;
                Ok(())
            })
        }),
    )
    .await
    .map_err(|_| Failure::refused())??;
    Ok(())
}

pub(super) async fn eligible_interfaces() -> io::Result<Vec<LanInterface>> {
    Ok(active_lan_interfaces()
        .await?
        .into_iter()
        .filter(|nic| bwu::valid_v4(nic.address))
        .collect())
}

fn bind(nic: &LanInterface) -> io::Result<TcpListener> {
    bind_share_port(None, |port| {
        let socket = TcpSocket::new_v4()?;
        socket.set_reuseaddr(true)?;
        // Source subnet alone cannot identify the arrival interface on Linux.
        SockRef::from(&socket).bind_device(Some(nic.name.as_bytes()))?;
        socket.bind((nic.address, port).into())?;
        socket.listen(MAX_SOCKETS as u32)
    })
}

async fn read_introduction(socket: NextSocket, peer_id: String) -> Result<Prepared> {
    let (reader, writer) = tokio::io::split(socket);
    let mut reader = Reader::new(reader);
    let intro = time::timeout(FRAME_TIMEOUT, reader.next(framing::MAX_CLEARTEXT_FRAME)).await??;
    bwu::check_introduction(&intro, &peer_id)?;
    Ok(Prepared {
        reader,
        writer,
        plaintext: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(medium: RequestMedium) -> n::ConnectionRequestFrame {
        n::ConnectionRequestFrame {
            endpoint_id: Some("Phon".into()),
            mediums: vec![medium.into()],
            ..Default::default()
        }
    }

    #[tokio::test(start_paused = true)]
    async fn offer_policy_requires_consent_wifi_lan_and_one_mib_remaining() {
        assert!(Offers::from_request(&request(RequestMedium::Bluetooth)).is_none());
        let mut offers = Offers::from_request(&request(RequestMedium::WifiLan)).unwrap();
        assert!(offers.next.is_none());
        offers.start(MIN_PROPOSAL_BYTES - 1);
        assert!(offers.next.is_none());
        offers.start(MIN_PROPOSAL_BYTES);
        assert_eq!(
            offers.next.as_ref().map(|timer| timer.deadline()),
            Some(Instant::now())
        );
        offers.received(1);
        assert!(offers.next.is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn first_offer_is_immediate_then_retries_in_ten_and_thirty_seconds() {
        let mut offers = Offers::from_request(&request(RequestMedium::WifiLan)).unwrap();
        offers.start(MIN_PROPOSAL_BYTES);
        for (index, delay) in [0, 10, 30].into_iter().enumerate() {
            offers.mock_listener_failure();
            let scheduled = Instant::now() + Duration::from_secs(delay);
            assert!(offers.open_next().await.is_err());
            assert_eq!(Instant::now(), scheduled);
            assert_eq!(offers.attempts, index + 1);
            offers.failed(Failure::refused());
        }
        assert!(offers.next.is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn partial_introduction_has_one_five_second_frame_deadline() {
        let (socket, mut peer) = tokio::io::duplex(128);
        let start = Instant::now();
        let send = async {
            peer.write_all(&[0, 0]).await.unwrap();
            time::sleep(Duration::from_secs(4)).await;
            peer.write_all(&[0, 8, 1]).await.unwrap();
        };
        let (result, ()) = tokio::join!(read_introduction(Box::new(socket), "Phon".into()), send);
        assert!(result.is_err());
        assert_eq!(start.elapsed(), FRAME_TIMEOUT);
    }

    #[tokio::test(start_paused = true)]
    async fn hotspot_proposal_uses_thirty_seconds_and_matches_only_its_own_refusal() {
        let path = UpgradePathInfo {
            medium: Some(Medium::WifiHotspot.into()),
            wifi_hotspot_credentials: Some(
                n::bandwidth_upgrade_negotiation_frame::upgrade_path_info::WifiHotspotCredentials {
                    port: Some(1234),
                    ..Default::default()
                },
            ),
            ..Default::default()
        };
        let (sent, written) = oneshot::channel();
        let mut proposal = Proposal::new(path.clone(), sent);
        assert!(!proposal.was_refused(Some(&path)));
        let now = Instant::now();
        proposal.written();
        assert_eq!(
            written.await.unwrap().duration_since(now),
            Duration::from_secs(30)
        );
        assert!(proposal.was_refused(Some(&path)));
        assert!(!proposal.was_refused(bwu::lan_path(&["10.0.0.1:1234".parse().unwrap()]).as_ref()));
        let mut other = path;
        other.wifi_hotspot_credentials.as_mut().unwrap().port = Some(5678);
        assert!(!proposal.was_refused(Some(&other)));
    }

    #[tokio::test(start_paused = true)]
    async fn refusal_matches_our_path_and_only_after_it_is_sent() {
        let path = bwu::lan_path(&["10.0.0.1:1234".parse().unwrap()]).unwrap();
        let (sent, _) = oneshot::channel();
        let mut proposal = Proposal::new(path.clone(), sent);
        assert!(!proposal.was_refused(Some(&path)));
        proposal.written();
        assert!(proposal.was_refused(Some(&path)));
        let crossing = bwu::lan_path(&["10.0.0.2:1234".parse().unwrap()]).unwrap();
        assert!(!proposal.was_refused(Some(&crossing)));
    }
}
