mod client;
mod discovery;
mod model;
mod server;
mod tls;

pub(super) use client::{Payload, Sender, TEXT_TOO_LONG};

use super::{
    discovery::{LocalSendDiscovery, Registry},
    download::Destination,
    session::consent_timeout,
    wait_until, Errors, Event,
};
use crate::state::{State, Store};
use discovery::{Multicast, Network, Peers, Rate};
use model::{Device, DATAGRAM_BYTES};
use server::{Connections, Server, CONNECTIONS};
use std::{
    net::{Ipv4Addr, SocketAddr, SocketAddrV4},
    sync::Arc,
    time::Duration,
};
use tokio::{
    sync::{mpsc, watch, Mutex},
    task::JoinSet,
    time::Instant,
};

const PORT: u16 = 53317;
const REFRESH: Duration = Duration::from_secs(20);
const REPLY_INTERVAL: Duration = Duration::from_secs(1);
const SYNC_INTERVAL: Duration = Duration::from_millis(500);
const REGISTER_SLOTS: usize = 4;

struct Coalesced {
    interval: Duration,
    next: Option<Instant>,
    pending: bool,
}
impl Coalesced {
    fn new(interval: Duration) -> Self {
        Self {
            interval,
            next: None,
            pending: false,
        }
    }
    fn ready(&self) -> bool {
        self.pending && self.next.is_none_or(|next| next <= Instant::now())
    }
    fn deadline(&self) -> Option<Instant> {
        self.next.filter(|_| self.pending)
    }
    fn complete(&mut self) {
        self.pending = false;
        self.next = Instant::now().checked_add(self.interval);
    }
}

struct Settings {
    ports: Vec<u16>,
    multicast: SocketAddrV4,
    disabled: bool,
}
impl Settings {
    fn read() -> Self {
        if cfg!(test) {
            return Self {
                ports: vec![0],
                multicast: SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0),
                disabled: true,
            };
        }
        let mut settings = Self {
            ports: (PORT..=53320).collect(),
            multicast: SocketAddrV4::new(Ipv4Addr::new(224, 0, 0, 167), PORT),
            disabled: false,
        };
        // Test overrides are excluded from production builds.
        if cfg!(feature = "connect-test") {
            settings.disabled =
                std::env::var_os("ANDROMEDA_CONNECT_LS_DISABLE").is_some_and(|v| v == "1");
            if let Some(port) = std::env::var("ANDROMEDA_CONNECT_LS_PORT")
                .ok()
                .and_then(|v| v.parse().ok())
            {
                settings.ports = vec![port];
            }
            if let Some(address) = std::env::var("ANDROMEDA_CONNECT_LS_MULTICAST")
                .ok()
                .and_then(|v| v.parse().ok())
            {
                settings.multicast = address;
            }
        }
        settings
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
struct Mode {
    receiving: bool,
    discovering: bool,
}
impl Mode {
    fn from_state(state: &State, discovering: bool) -> Self {
        let enabled = state
            .features
            .iter()
            .any(|feature| feature == "quick-share");
        Self {
            receiving: enabled
                && match state.quick_share_visibility.as_str() {
                    "everyone" => true,
                    "everyone-temporary" => state.quick_share_visible_until > super::now(),
                    _ => false,
                },
            discovering: enabled && discovering,
        }
    }
    fn visible(self) -> bool {
        self.receiving
    }
    fn active(self) -> bool {
        self.receiving || self.discovering
    }
}

pub(super) struct Input {
    pub store: Store,
    pub destination: Destination,
    pub errors: Errors,
    pub events: mpsc::Sender<Event>,
    pub registry: Arc<Mutex<Registry>>,
    pub configuration: watch::Receiver<State>,
    pub discovering: watch::Receiver<bool>,
    pub shutdown: watch::Receiver<bool>,
    pub sender: watch::Sender<Option<Arc<Sender>>>,
}

pub(super) async fn run(input: Input) {
    let errors = input.errors.clone();
    let registry = input.registry.clone();
    let sender = input.sender.clone();
    if let Err(error) = serve(input, Settings::read()).await {
        tracing::warn!(%error, "LocalSend stopped");
    }
    sender.send_replace(None);
    let mut registry = registry.lock().await;
    let _ = registry
        .localsend_status(&errors.connection, LocalSendDiscovery::Stopped)
        .await;
    let _ = registry
        .localsend(&errors.connection, Default::default())
        .await;
    drop(registry);
    let _ = errors.update(|status| status.localsend = None).await;
}

async fn serve(input: Input, settings: Settings) -> crate::Result<()> {
    let Input {
        store,
        destination,
        errors,
        events,
        registry,
        mut configuration,
        mut discovering,
        mut shutdown,
        sender,
    } = input;
    if settings.disabled {
        return Ok(());
    }
    let (registrations, mut registered) = mpsc::channel(16);
    let (server, mut offers) = Server::new(
        {
            let configuration = configuration.clone();
            let discovering = discovering.clone();
            move || Mode::from_state(&configuration.borrow(), *discovering.borrow())
        },
        registrations,
    );
    let mut mode = Mode::default();
    let connection_slots = Connections::default();
    let mut connections = JoinSet::new();
    let mut transfers = JoinSet::new();
    let mut registering = JoinSet::new();
    let mut warned = std::collections::HashSet::new();
    let mut identity = None;
    let mut listener = None;
    let mut multicast = None;
    let mut network = Network::open().ok();
    let mut interfaces = Vec::new();
    let mut peers = Peers::default();
    let mut rate = Rate::default();
    let mut bytes = [0; DATAGRAM_BYTES.saturating_add(1)];
    let mut own = None;
    let mut refresh = None;
    let mut replies = Coalesced::new(REPLY_INTERVAL);
    let mut sync = Coalesced::new(SYNC_INTERVAL);
    let mut reconfigure = true;
    let mut network_changed = false;
    let mut visibility = String::new();
    let mut alias = String::new();

    while !*shutdown.borrow() {
        let mut discovery_status = None;
        if reconfigure {
            let config = configuration.borrow_and_update().clone();
            let discovery_requested = *discovering.borrow_and_update();
            let next_mode = Mode::from_state(&config, discovery_requested);
            let start_discovery = next_mode.discovering && !mode.discovering;
            let changed = next_mode != mode
                || visibility != config.quick_share_visibility
                || alias != config.device_name;
            visibility = config.quick_share_visibility;
            alias = config.device_name;
            mode = next_mode;
            if !mode.visible() {
                server.cancel();
            }
            let mut error = None;
            if mode.active() {
                if identity.is_none() {
                    let store = store.clone();
                    identity = tokio::task::spawn_blocking(move || tls::Identity::load(&store))
                        .await?
                        .ok()
                        .map(Arc::new);
                }
                if identity.is_some() && listener.is_none() {
                    listener = server::bind(settings.ports.iter().copied()).await;
                }
                let was_listening = own.is_some();
                own = match (&identity, &listener) {
                    (Some(identity), Some(listener)) => Some(Device::local(
                        alias.clone(),
                        identity.fingerprint.clone(),
                        listener.local_addr()?.port(),
                    )),
                    _ => None,
                };
                let was_joined = multicast.is_some();
                if network_changed {
                    multicast = None;
                    sync.pending |= peers.deadline().is_some();
                    peers.clear();
                    replies.pending = false;
                    registering.shutdown().await;
                }
                if !was_listening || network_changed || multicast.is_none() {
                    interfaces = discovery::interfaces(settings.multicast)
                        .await
                        .unwrap_or_default();
                }
                if multicast.is_none() && own.is_some() {
                    multicast = Multicast::bind(settings.multicast, &interfaces).ok();
                }
                error = if identity.is_none() {
                    Some("tls")
                } else if listener.is_none() {
                    Some("port-busy")
                } else if multicast.is_none() {
                    Some("multicast-unavailable")
                } else {
                    None
                };
                if let Some((multicast, own)) = multicast.as_ref().zip(own.as_ref()) {
                    if changed || network_changed || !was_listening || !was_joined {
                        multicast.announce(own, true).await;
                        refresh = None;
                    }
                }
            } else {
                listener = None;
                multicast = None;
                own = None;
                peers.clear();
                replies.pending = false;
                connections.abort_all();
            }
            sender.send_replace(own.as_ref().zip(identity.as_ref()).map(|(own, identity)| {
                Arc::new(Sender::new(
                    identity.clone(),
                    own.clone(),
                    settings.multicast,
                ))
            }));
            if mode.discovering && multicast.is_some() {
                if refresh.is_none() {
                    refresh = Instant::now().checked_add(REFRESH);
                }
            } else {
                refresh = None;
            }
            if !mode.discovering {
                registering.shutdown().await;
            }
            if let Some(error) = error {
                if warned.insert(error) {
                    tracing::warn!(error, "LocalSend unavailable");
                }
            }
            errors.update(|status| status.localsend = error).await?;
            sync.pending |= peers.expire(Instant::now());
            // Starting a send discovery can register with peers already on the LAN.
            // Incoming announcements never initiate a TCP connection.
            if let Some((identity, own)) = identity
                .as_ref()
                .zip(own.as_ref())
                .filter(|_| start_discovery)
            {
                for peer in peers.targets().into_values() {
                    let ip = *peer.address.ip();
                    if !discovery::on_subnet(&interfaces, settings.multicast, ip) {
                        continue;
                    }
                    if registering.len() == REGISTER_SLOTS {
                        break;
                    }
                    let (identity, own) = (identity.clone(), own.clone());
                    let mut discovering = discovering.clone();
                    registering.spawn(async move {
                        tokio::select! {
                            biased;
                            _ = discovering.wait_for(|active| !*active) => None,
                            proven = client::register(&identity, peer.address, peer.fingerprint.clone(), own) => proven.then_some(peer),
                        }
                    });
                }
            }
            // Reconfiguration can reopen discovery with cached peers, or disable it before
            // Quick Share clears its registry.
            sync.pending = discovery_requested
                && (sync.pending || !mode.discovering || peers.deadline().is_some());
            if mode.discovering {
                discovery_status = Some(if multicast.is_some() {
                    LocalSendDiscovery::Ready
                } else {
                    LocalSendDiscovery::Failed
                });
            }
            network_changed = false;
            reconfigure = false;
        }

        if replies.ready() {
            if let Some((multicast, own)) = multicast.as_ref().zip(own.as_ref()) {
                multicast.announce(own, false).await;
            }
            replies.complete();
        }
        let sync_peers = sync.ready();
        if discovery_status.is_some() || sync_peers {
            let mut registry = registry.lock().await;
            // Setup may have awaited across a stop and a new discovery request.
            if let Some(status) =
                discovery_status.filter(|_| !discovering.has_changed().unwrap_or(true))
            {
                registry
                    .localsend_status(&errors.connection, status)
                    .await?;
            }
            if sync_peers && !discovering.has_changed().unwrap_or(true) {
                peers.expire(Instant::now());
                registry
                    .localsend(&errors.connection, peers.targets())
                    .await?;
                sync.complete();
            }
        }

        let mut update_peers = false;
        tokio::select! {
            _ = shutdown.changed() => break,
            _ = configuration.changed() => reconfigure = true,
            _ = discovering.changed() => reconfigure = true,
            result = async { match &network {
                Some(network) => network.changed().await,
                None => std::future::pending().await,
            } } => {
                if result.is_ok() { network_changed = true; reconfigure = true; }
                else { network = None; }
            },
            Some(offer) = offers.recv() => {
                transfers.spawn(offer.run(destination.clone(), events.clone(), consent_timeout()));
            },
            Some(_) = transfers.join_next(), if !transfers.is_empty() => {},
            Some(_) = connections.join_next(), if !connections.is_empty() => {},
            Some(result) = registering.join_next(), if !registering.is_empty() => {
                if let Ok(Some(peer)) = result {
                    update_peers = peers.prove(peer, Instant::now());
                }
            },
            _ = wait_until(replies.deadline()) => {},
            _ = wait_until(sync.deadline()) => {},
            _ = wait_until(refresh) => {
                if let Some((multicast, own)) = multicast.as_ref().zip(own.as_ref()) {
                    multicast.announce(own, true).await;
                }
                refresh = Instant::now().checked_add(REFRESH);
            },
            _ = wait_until(peers.deadline()) => {
                update_peers = peers.expire(Instant::now());
            },
            result = async { match &listener {
                Some(listener) => listener.accept().await,
                None => std::future::pending().await,
            } }, if connections.len() < CONNECTIONS => {
                if let Ok((socket, SocketAddr::V4(address))) = result {
                    if !discovery::on_subnet(&interfaces, settings.multicast, *address.ip()) {
                        continue;
                    }
                    if let Some(((slot, identity), own)) = connection_slots.acquire(*address.ip()).zip(identity.as_ref()).zip(own.as_ref()) {
                        let (server, identity, own) = (server.clone(), identity.clone(), own.clone());
                        let deadline = Instant::now().checked_add(server::REQUEST_TIMEOUT).ok_or("invalid LocalSend deadline")?;
                        connections.spawn(async move {
                            let _slot = slot;
                            server.serve(socket, *address.ip(), own, &identity, deadline).await;
                        });
                    }
                }
            },
            Some((ip, device, proven)) = registered.recv() => {
                if let Some(own) = &own {
                    if discovery::on_subnet(&interfaces, settings.multicast, ip) {
                        update_peers = peers.record(ip, device, proven, &own.fingerprint, Instant::now());
                    }
                }
            },
            result = async { match &multicast {
                Some(multicast) => multicast.socket.recv_from(&mut bytes).await,
                None => std::future::pending().await,
            } } => {
                if let (Ok((len, SocketAddr::V4(address))), Some(own)) = (result, &own)
                {
                    let ip = *address.ip();
                    let now = Instant::now();
                    if discovery::on_subnet(&interfaces, settings.multicast, ip) && rate.allow(ip, now) {
                        if let Some(announcement) = bytes.get(..len).and_then(Peers::announcement) {
                            if announcement.device.fingerprint == own.fingerprint { continue; }
                            replies.pending |= announcement.announce;
                            update_peers = peers.record(ip, announcement.device, false, &own.fingerprint, now);
                        }
                    }
                }
            },
        }
        sync.pending |= update_peers && mode.discovering;
    }

    server.cancel();
    connections.shutdown().await;
    registering.shutdown().await;
    while transfers.join_next().await.is_some() {}
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::time;

    #[tokio::test(start_paused = true)]
    async fn multicast_replies_coalesce_announces_within_a_second() {
        let mut replies = Coalesced::new(REPLY_INTERVAL);
        let start = Instant::now();
        replies.pending = true;
        assert!(replies.ready());
        replies.complete();

        for _ in 0..2 {
            time::advance(Duration::from_millis(200)).await;
            replies.pending = true;
            assert!(!replies.ready());
            assert_eq!(replies.deadline(), Some(start + REPLY_INTERVAL));
        }

        time::advance(Duration::from_millis(599)).await;
        assert!(!replies.ready());
        time::advance(Duration::from_millis(1)).await;
        assert!(replies.ready());
        replies.complete();
        time::advance(REPLY_INTERVAL).await;
        assert!(!replies.ready());
        assert!(replies.deadline().is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn alias_burst_syncs_at_the_leading_edge_and_then_with_the_latest_state() {
        let mut sync = Coalesced::new(SYNC_INTERVAL);
        let mut peers = Peers::default();
        let mut synced = Vec::new();
        let ip = Ipv4Addr::new(10, 99, 0, 2);
        let start = Instant::now();
        for n in 0..10 {
            let peer = Device::local(format!("Alias {n}"), "AB".repeat(32), 1234);
            sync.pending |= peers.record(ip, peer, false, &"FF".repeat(32), Instant::now());
            if sync.ready() {
                synced.push(peers.targets());
                sync.complete();
            }
            time::advance(Duration::from_millis(10)).await;
        }
        assert_eq!(synced.len(), 1);
        assert_eq!(synced[0]["ls-ABABABABABABABAB"].name, "Alias 0");
        assert_eq!(sync.deadline(), Some(start + SYNC_INTERVAL));

        time::advance(Duration::from_millis(400)).await;
        assert!(sync.ready());
        synced.push(peers.targets());
        sync.complete();
        assert_eq!(synced.len(), 2);
        assert_eq!(synced[1]["ls-ABABABABABABABAB"].name, "Alias 9");
        assert!(sync.deadline().is_none());
    }
}
