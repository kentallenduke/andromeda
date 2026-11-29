use crate::{devices::Trusted, quickshare, ROOT};
use std::{
    borrow::Cow,
    collections::HashMap,
    sync::{Arc, RwLock},
};
use tokio::sync::{mpsc, oneshot};
use zbus::{
    fdo, interface,
    object_server::{Interface, SignalEmitter},
    Connection, Variant,
};

#[derive(Clone, Debug)]
pub enum Action {
    Accept(String),
    Reject,
    RejectKey(String),
    Unpair,
    Ring,
    QuickShareTrust(bool),
    Phone(crate::app::PhoneAction),
}
#[derive(Debug, PartialEq, Eq)]
pub struct QuickSharePeer {
    pub id: String,
    pub name: String,
    pub trusted: bool,
}
pub enum Command {
    QuickSharePeer(std::net::IpAddr, oneshot::Sender<Option<QuickSharePeer>>),
    QuickShareTrust(
        std::net::IpAddr,
        String,
        oneshot::Sender<Option<crate::controller::QuickShareTrust>>,
    ),
    LinkedTarget(
        String,
        oneshot::Sender<fdo::Result<quickshare::linked::Target>>,
    ),
    Mount(
        String,
        oneshot::Sender<fdo::Result<crate::features::sftp::Receiver>>,
    ),
    App(String, Action, oneshot::Sender<fdo::Result<()>>),
    Device(String, Action, oneshot::Sender<fdo::Result<()>>),
    RequestPair(String, oneshot::Sender<fdo::Result<String>>),
    Import(Vec<Trusted>, oneshot::Sender<fdo::Result<()>>),
    Refresh(oneshot::Sender<fdo::Result<()>>),
}
#[derive(Clone)]
pub struct Handle(pub mpsc::Sender<Command>);
impl Handle {
    pub async fn quick_share_peer(&self, peer: std::net::IpAddr) -> Option<QuickSharePeer> {
        self.quick_share_query(|reply| Command::QuickSharePeer(peer, reply))
            .await
    }
    pub async fn quick_share_trust(
        &self,
        peer: std::net::IpAddr,
        id: &str,
    ) -> Option<crate::controller::QuickShareTrust> {
        self.quick_share_query(|reply| Command::QuickShareTrust(peer, id.into(), reply))
            .await
    }
    async fn quick_share_query<T>(
        &self,
        make: impl FnOnce(oneshot::Sender<Option<T>>) -> Command,
    ) -> Option<T> {
        let (tx, rx) = oneshot::channel();
        self.0.try_send(make(tx)).ok()?;
        tokio::time::timeout(std::time::Duration::from_secs(1), rx)
            .await
            .ok()?
            .ok()?
    }
    pub async fn call<T>(
        &self,
        make: impl FnOnce(oneshot::Sender<fdo::Result<T>>) -> Command,
    ) -> fdo::Result<T> {
        let (tx, rx) = oneshot::channel();
        self.0
            .try_send(make(tx))
            .map_err(|_| fdo::Error::Failed("phone service busy or unavailable".into()))?;
        rx.await
            .map_err(|_| fdo::Error::Failed("phone service unavailable".into()))?
    }
}
#[derive(Clone, PartialEq, Eq)]
pub struct View {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub paired: bool,
    pub quick_share_trusted: bool,
    pub reachable: bool,
    pub verification_key: String,
    pub pair_state: String,
    pub battery: (bool, bool, i32),
}
impl View {
    pub fn display_name(&self) -> String {
        let name = crate::features::display_name(&self.name, 32);
        if name.is_empty() {
            "Unknown Device".into()
        } else {
            name
        }
    }
}
#[derive(Clone)]
pub struct Device {
    view: Arc<RwLock<View>>,
    handle: Handle,
    id: String,
}
impl Device {
    async fn prepare_linked_files(
        &self,
        paths: Vec<String>,
        header: &zbus::message::Header<'_>,
        connection: &Connection,
        wait_for_start: bool,
    ) -> fdo::Result<String> {
        let deadline = quickshare::file_deadline();
        let prepare = async {
            crate::callers::authorize_shell(connection, Some(header)).await?;
            let owner = if wait_for_start {
                Some(
                    header
                        .sender()
                        .ok_or_else(quickshare::linked::unavailable)?
                        .to_string(),
                )
            } else {
                None
            };
            let target = self
                .handle
                .call(|reply| Command::LinkedTarget(self.id.clone(), reply))
                .await?;
            quickshare::send_linked(connection, target, paths, deadline, owner).await
        };
        tokio::time::timeout_at(deadline, prepare)
            .await
            .map_err(|_| quickshare::preparation_timeout())?
    }
    pub fn new(view: View, handle: Handle) -> Self {
        Self {
            id: view.id.clone(),
            view: Arc::new(RwLock::new(view)),
            handle,
        }
    }
    pub fn view(&self) -> View {
        self.view.read().unwrap().clone()
    }
    pub fn path(&self) -> String {
        format!("{ROOT}/device/{}", self.id)
    }
    pub async fn publish(&self, connection: &Connection, next: View) -> zbus::Result<()> {
        let previous = self.view();
        *self.view.write().unwrap() = next.clone();
        let emitter = SignalEmitter::new(connection, self.path())?;
        if previous.battery != next.battery {
            self.battery_changed(&emitter).await?;
        }
        if previous.name != next.name && previous.display_name() != next.display_name() {
            self.name_changed(&emitter).await?;
        }
        if previous.kind != next.kind {
            self.type_changed(&emitter).await?;
        }
        if previous.paired != next.paired {
            self.paired_changed(&emitter).await?;
        }
        if previous.quick_share_trusted != next.quick_share_trusted {
            self.quick_share_trusted_changed(&emitter).await?;
        }
        if previous.reachable != next.reachable {
            self.reachable_changed(&emitter).await?;
        }
        if (previous.paired && previous.reachable) != (next.paired && next.reachable) {
            self.connected_changed(&emitter).await?;
        }
        let mut pairing = HashMap::new();
        if previous.pair_state != next.pair_state {
            pairing.insert("PairState", Variant::from(next.pair_state.as_str()));
        }
        if previous.verification_key != next.verification_key {
            pairing.insert(
                "VerificationKey",
                Variant::from(next.verification_key.as_str()),
            );
        }
        if !pairing.is_empty() {
            fdo::Properties::properties_changed(
                &emitter,
                <Self as Interface>::name(),
                pairing,
                Cow::Borrowed(&[]),
            )
            .await?;
        }
        Ok(())
    }
    async fn mount(&self) -> fdo::Result<(String, String)> {
        let (deadline, mut receiver) = self
            .handle
            .call(|reply| Command::Mount(self.id.clone(), reply))
            .await
            .map_err(|_| fdo::Error::Failed("not connected".into()))?;
        loop {
            if let Some(answer) = receiver.borrow_and_update().clone() {
                return answer.map_err(|message| fdo::Error::Failed(message.into()));
            }
            tokio::time::timeout_at(deadline, receiver.changed())
                .await
                .map_err(|_| fdo::Error::Failed("phone did not answer".into()))?
                .map_err(|_| fdo::Error::Failed("not connected".into()))?;
        }
    }
    async fn action(&self, action: Action) -> fdo::Result<()> {
        self.handle
            .call(|reply| Command::Device(self.id.clone(), action, reply))
            .await
    }
}
#[interface(name = "org.gnome.Andromeda.Connect1.Device")]
impl Device {
    #[zbus(property(emits_changed_signal = "const"))]
    fn id(&self) -> String {
        self.id.clone()
    }
    #[zbus(property)]
    fn name(&self) -> String {
        self.view.read().unwrap().display_name()
    }
    #[zbus(property, name = "Type")]
    fn device_type(&self) -> String {
        self.view().kind
    }
    #[zbus(property(emits_changed_signal = "const"))]
    fn protocol(&self) -> &str {
        "kdeconnect"
    }
    #[zbus(property)]
    fn paired(&self) -> bool {
        self.view().paired
    }
    #[zbus(property)]
    fn quick_share_trusted(&self) -> bool {
        self.view().quick_share_trusted
    }
    #[zbus(property)]
    async fn set_quick_share_trusted(
        &self,
        trusted: bool,
        #[zbus(header)] header: Option<zbus::message::Header<'_>>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<()> {
        crate::callers::authorize_shell(connection, header.as_ref()).await?;
        self.action(Action::QuickShareTrust(trusted)).await
    }
    #[zbus(property)]
    fn connected(&self) -> bool {
        let view = self.view();
        view.paired && view.reachable
    }
    #[zbus(property)]
    fn reachable(&self) -> bool {
        self.view().reachable
    }
    #[zbus(property)]
    fn pair_state(&self) -> String {
        self.view().pair_state
    }
    #[zbus(property)]
    fn verification_key(&self) -> String {
        self.view().verification_key
    }
    #[zbus(property)]
    fn battery(&self) -> (bool, bool, i32) {
        self.view().battery
    }
    async fn mount_files(
        &self,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<(String, String)> {
        crate::callers::authorize(connection, Some(&header)).await?;
        self.mount().await
    }
    #[zbus(out_args("id"))]
    async fn send_files(
        &self,
        paths: Vec<String>,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<String> {
        self.prepare_linked_files(paths, &header, connection, false)
            .await
    }
    #[zbus(out_args("id"))]
    async fn prepare_files(
        &self,
        paths: Vec<String>,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<String> {
        self.prepare_linked_files(paths, &header, connection, true)
            .await
    }
    async fn ring(
        &self,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<()> {
        crate::callers::authorize(connection, Some(&header)).await?;
        self.action(Action::Ring).await
    }
    #[zbus(signal)]
    pub async fn call_state(
        emitter: &SignalEmitter<'_>,
        state: &str,
        contact: &str,
    ) -> zbus::Result<()>;
    #[zbus(out_args("verification_key"))]
    async fn request_pair(
        &self,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<String> {
        crate::callers::authorize_shell(connection, Some(&header)).await?;
        self.handle
            .call(|reply| Command::RequestPair(self.id.clone(), reply))
            .await
    }
    /// `verification_key` is the key the user compared; a request that changed since is refused.
    async fn accept_pair(
        &self,
        verification_key: String,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<()> {
        crate::callers::authorize_shell(connection, Some(&header)).await?;
        self.action(Action::Accept(verification_key)).await
    }
    async fn reject_pair(
        &self,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<()> {
        crate::callers::authorize(connection, Some(&header)).await?;
        self.action(Action::Reject).await
    }
    async fn reject_pair_key(
        &self,
        expected_key: String,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<()> {
        crate::callers::authorize(connection, Some(&header)).await?;
        self.action(Action::RejectKey(expected_key)).await
    }
    async fn unpair(
        &self,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<()> {
        crate::callers::authorize(connection, Some(&header)).await?;
        self.action(Action::Unpair).await
    }
    #[zbus(signal)]
    pub async fn pair_requested(
        emitter: &SignalEmitter<'_>,
        verification_key: &str,
    ) -> zbus::Result<()>;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn quick_share_query_fails_closed_when_busy_closed_or_unanswered() {
        let peer = "10.99.0.1".parse().unwrap();
        let (sender, mut commands) = mpsc::channel(1);
        let handle = Handle(sender);
        let server = async {
            let Command::QuickSharePeer(address, reply) = commands.recv().await.unwrap() else {
                panic!("expected peer query");
            };
            assert_eq!(address, peer);
            let _ = reply.send(Some(QuickSharePeer {
                id: "id".into(),
                name: "paired name".into(),
                trusted: false,
            }));
        };
        let (result, ()) = tokio::join!(handle.quick_share_peer(peer), server);
        assert_eq!(
            result,
            Some(QuickSharePeer {
                id: "id".into(),
                name: "paired name".into(),
                trusted: false
            })
        );
        // Holding the reply open must still expire, with no controller progress.
        assert_eq!(handle.quick_share_peer(peer).await, None);
        assert_eq!(handle.quick_share_peer(peer).await, None); // Queue is full.
        let Command::QuickSharePeer(_, reply) = commands.recv().await.unwrap() else {
            panic!("expected peer query");
        };
        assert!(reply.is_closed());
        let server = async {
            drop(commands.recv().await.unwrap());
        };
        let (result, ()) = tokio::join!(handle.quick_share_peer(peer), server);
        assert_eq!(result, None);
        drop(commands);
        assert_eq!(handle.quick_share_peer(peer).await, None);
    }

    #[tokio::test]
    async fn mount_method_returns_secrets_only_to_callers_and_obeys_its_deadline() {
        let (sender, mut commands) = mpsc::channel(4);
        let device = Device::new(
            View {
                id: "fixture".into(),
                name: "Phone".into(),
                kind: "phone".into(),
                paired: true,
                quick_share_trusted: false,
                reachable: true,
                verification_key: String::new(),
                pair_state: String::new(),
                battery: (false, false, -1),
            },
            Handle(sender),
        );
        let server = async {
            if let Command::Mount(id, reply) = commands.recv().await.unwrap() {
                assert_eq!(id, "fixture");
                let pending = crate::features::sftp::Pending::new();
                reply.send(Ok(pending.subscribe())).unwrap();
                pending.finish(Ok(("uri".into(), "one-time password".into())));
            } else {
                panic!("expected Mount command");
            }
        };
        let (answer, ()) = tokio::join!(device.mount(), server);
        assert_eq!(answer.unwrap(), ("uri".into(), "one-time password".into()));
        let server = async {
            if let Command::Mount(_, reply) = commands.recv().await.unwrap() {
                let mut pending = crate::features::sftp::Pending::new();
                pending.deadline = tokio::time::Instant::now();
                reply.send(Ok(pending.subscribe())).unwrap();
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        };
        let (answer, ()) = tokio::join!(device.mount(), server);
        assert!(
            matches!(answer, Err(fdo::Error::Failed(message)) if message == "phone did not answer")
        );
    }

    fn test_device() -> Device {
        let (sender, _) = mpsc::channel(1);
        Device::new(
            View {
                id: "fixture".into(),
                name: "Phone".into(),
                kind: "phone".into(),
                paired: false,
                quick_share_trusted: false,
                reachable: true,
                verification_key: String::new(),
                pair_state: String::new(),
                battery: (false, false, -1),
            },
            Handle(sender),
        )
    }

    #[test]
    fn phone_name_and_pairing_prompt_use_the_same_display_label() {
        let (sender, _) = mpsc::channel(1);
        let mut view = test_device().view();
        view.name = "\u{202e}電\u{200b}話\u{009f} 🪐\u{034f}".into();
        let device = Device::new(view.clone(), Handle(sender.clone()));
        assert_eq!(device.name(), "電話 🪐");
        assert_eq!(device.view().name, view.name);
        let prompt = crate::app::pair_request(&view.id, &view.display_name(), "12345678");
        assert_eq!(
            <&str>::try_from(&prompt.fields["title"]).unwrap(),
            "Pair with 電話 🪐?"
        );
        view.name = "\u{2029}\u{a0} ".into();
        assert_eq!(view.display_name(), "Unknown Device");
        view.name = "\u{200d}\u{2066}\u{0000}".into();
        assert_eq!(Device::new(view, Handle(sender)).name(), "Unknown Device");
    }

    #[tokio::test]
    async fn pair_state_and_verification_key_are_published_together() {
        use std::{future::poll_fn, pin::Pin, time::Duration};
        use zbus::{export::futures_core::Stream, MatchRule, MessageStream};

        let device = test_device();
        let (server, peer) = zbus::connection::socket::Channel::pair();
        let guid = zbus::Guid::generate();
        let server = zbus::connection::Builder::authenticated_socket(server, guid.clone())
            .p2p()
            .build()
            .await
            .unwrap();
        let peer = zbus::connection::Builder::authenticated_socket(peer, guid)
            .p2p()
            .build()
            .await
            .unwrap();
        let rule = MatchRule::builder()
            .msg_type(zbus::message::Type::Signal)
            .path(device.path())
            .interface("org.freedesktop.DBus.Properties")
            .member("PropertiesChanged")
            .build()
            .unwrap();
        let mut changes = MessageStream::for_match_rule(rule, &peer, None)
            .await
            .unwrap();
        for (state, key) in [("incoming", "1234ABCD"), ("", "")] {
            let mut view = device.view();
            view.pair_state = state.into();
            view.verification_key = key.into();
            device.publish(&server, view).await.unwrap();

            let message = tokio::time::timeout(
                Duration::from_secs(1),
                poll_fn(|cx| Pin::new(&mut changes).poll_next(cx)),
            )
            .await
            .unwrap()
            .unwrap()
            .unwrap();
            let body = message.body();
            let (interface, changed, invalidated): (&str, HashMap<&str, Variant<'_>>, Vec<&str>) =
                body.deserialize().unwrap();
            assert_eq!(interface, <Device as Interface>::name().as_str());
            assert_eq!(
                changed,
                HashMap::from([
                    ("PairState", Variant::from(state)),
                    ("VerificationKey", Variant::from(key)),
                ])
            );
            assert!(invalidated.is_empty());
        }
    }

    #[test]
    fn send_files_introspects_as_paths_to_id() {
        use zbus::object_server::Interface;
        let mut xml = String::new();
        test_device().introspect_to_writer(&mut xml, 0);
        let (_, method) = xml.split_once(r#"<method name="SendFiles">"#).unwrap();
        let (args, _) = method.split_once("</method>").unwrap();
        assert_eq!(
            args.lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .collect::<Vec<_>>(),
            [
                r#"<arg name="paths" type="as" direction="in"/>"#,
                r#"<arg name="id" type="s" direction="out"/>"#,
            ]
        );
    }

    #[test]
    fn pairing_methods_introspect_with_key_and_legacy_signatures() {
        use zbus::object_server::Interface;
        let mut xml = String::new();
        test_device().introspect_to_writer(&mut xml, 0);
        for (method, expected) in [
            (
                "RequestPair",
                r#"<arg name="verification_key" type="s" direction="out"/>"#,
            ),
            (
                "RejectPairKey",
                r#"<arg name="expected_key" type="s" direction="in"/>"#,
            ),
            ("RejectPair", ""),
        ] {
            let (_, body) = xml
                .split_once(&format!(r#"<method name="{method}">"#))
                .unwrap();
            assert_eq!(body.split_once("</method>").unwrap().0.trim(), expected);
        }
    }

    #[test]
    fn pair_state_property_exposes_empty_incoming_and_outgoing() {
        let device = test_device();
        assert_eq!(device.pair_state(), "");
        for state in ["outgoing", "incoming", ""] {
            device.view.write().unwrap().pair_state = state.into();
            assert_eq!(device.pair_state(), state);
        }
    }
}
