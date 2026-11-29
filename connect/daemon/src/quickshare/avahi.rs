use super::{Errors, Result};
use andromeda_connect_quickshare::endpoint::{self, Endpoint};
use std::{future::poll_fn, time::Duration};
use tokio::{
    sync::{mpsc, watch},
    task::JoinSet,
};
use zbus::{
    export::futures_core::Stream, message::Type, Connection, MatchRule, MessageStream, Proxy,
};
const NAME: &str = "org.freedesktop.Avahi";
#[derive(Clone, PartialEq, Eq)]
pub(super) struct Advertisement {
    pub port: u16,
    pub endpoint: Endpoint,
    pub salt: [u8; 16],
}
struct Group {
    proxy: Proxy<'static>,
    states: watch::Receiver<Option<zbus::Message>>,
    _drainers: JoinSet<()>,
    instance: String,
    port: u16,
    txt: Vec<Vec<u8>>,
}
// Drain before any publication call. Even the narrow owner/group streams can
// fill during a restart burst or repeated StateChanged while a call is pending.
fn drain<S>(mut stream: S, tasks: &mut JoinSet<()>) -> watch::Receiver<Option<zbus::Message>>
where
    S: Stream<Item = zbus::Message> + Send + Unpin + 'static,
{
    let (sender, receiver) = watch::channel(None);
    tasks.spawn(async move {
        while let Some(message) = poll_fn(|cx| std::pin::Pin::new(&mut stream).poll_next(cx)).await
        {
            if sender.send(Some(message)).is_err() {
                break;
            }
        }
    });
    receiver
}
impl Group {
    async fn announce(&self, reset: bool) -> Result<()> {
        tokio::time::timeout(Duration::from_secs(5), async {
            if reset {
                self.proxy.call::<_, _, ()>("Reset", &()).await?;
            }
            self.proxy
                .call::<_, _, ()>(
                    "AddService",
                    &(
                        -1i32,
                        0i32,
                        0u32,
                        &self.instance,
                        endpoint::SERVICE,
                        "local",
                        "",
                        self.port,
                        &self.txt,
                    ),
                )
                .await?;
            self.proxy.call::<_, _, ()>("Commit", &()).await?;
            Ok::<(), zbus::Error>(())
        })
        .await??;
        Ok(())
    }
    async fn close(self) {
        let _ = tokio::time::timeout(
            Duration::from_secs(2),
            self.proxy.call::<_, _, ()>("Reset", &()),
        )
        .await;
        let _ = tokio::time::timeout(
            Duration::from_secs(2),
            self.proxy.call::<_, _, ()>("Free", &()),
        )
        .await;
    }
}
async fn publish(bus: &Connection, ad: &Advertisement, id: [u8; 4]) -> Result<Group> {
    let dbus = zbus::fdo::DBusProxy::new(bus).await?;
    let owner = tokio::time::timeout(
        Duration::from_secs(2),
        dbus.get_name_owner(NAME.try_into()?),
    )
    .await??;
    let server = Proxy::new_owned(
        bus.clone(),
        owner.to_string(),
        "/",
        "org.freedesktop.Avahi.Server",
    )
    .await?;
    let path: zbus::OwnedObjectPath =
        tokio::time::timeout(Duration::from_secs(2), server.call("EntryGroupNew", &())).await??;
    let proxy = Proxy::new_owned(
        bus.clone(),
        owner.to_string(),
        path,
        "org.freedesktop.Avahi.EntryGroup",
    )
    .await?;
    let mut drainers = JoinSet::new();
    let states = drain(proxy.receive_signal("StateChanged").await?, &mut drainers);
    let group = Group {
        proxy,
        states,
        _drainers: drainers,
        instance: endpoint::instance(id),
        port: ad.port,
        txt: vec![format!("n={}", ad.endpoint.txt_with_salt(&ad.salt)?).into_bytes()],
    };
    if group.announce(false).await.is_err() {
        group.close().await;
        return Err("Avahi publication failed".into());
    }
    Ok(group)
}
async fn connected(
    bus: &Connection,
    advertisements: &mut watch::Receiver<Option<Advertisement>>,
    refreshes: &mut mpsc::Receiver<()>,
    errors: &Errors,
    own: &watch::Sender<Option<String>>,
    ids: &watch::Sender<[u8; 4]>,
) -> Result<()> {
    let rule = MatchRule::builder()
        .msg_type(Type::Signal)
        .sender("org.freedesktop.DBus")
        .interface("org.freedesktop.DBus")
        .member("NameOwnerChanged")
        .add_arg(NAME)
        .build()?;
    let mut owners_stream =
        MessageStream::for_match_rule(rule, bus, std::num::NonZeroUsize::new(8)).await?;
    let (owners_tx, mut owners) = watch::channel(());
    let mut drainers = JoinSet::new();
    drainers.spawn(async move {
        while let Some(Ok(_)) =
            poll_fn(|cx| std::pin::Pin::new(&mut owners_stream).poll_next(cx)).await
        {
            if owners_tx.send(()).is_err() {
                break;
            }
        }
    });
    let mut group: Option<Group> = None;
    let mut id = *ids.borrow();
    let mut retried = false;
    let mut update = true;
    loop {
        if update {
            if let Some(old) = group.take() {
                old.close().await;
            }
            let ad = advertisements.borrow_and_update().clone();
            if let Some(ad) = ad {
                ids.send_if_modified(|old| {
                    if *old == id {
                        false
                    } else {
                        *old = id;
                        true
                    }
                });
                own.send_replace(Some(endpoint::instance(id)));
                match publish(bus, &ad, id).await {
                    Ok(next) => {
                        group = Some(next);
                    }
                    Err(_) => {
                        errors.update(|status| status.publish = true).await?;
                    }
                }
            } else {
                errors.update(|status| status.publish = false).await?;
                return Ok(());
            }
            update = false;
        }
        tokio::select! {
            changed = advertisements.changed() => {
                if changed.is_err() { break; }
                retried = false; update = true;
            },
            Some(()) = refreshes.recv() => {
                // Refresh only the current publication; never replay a sighting
                // across a visibility or endpoint change.
                if !advertisements.has_changed()? && advertisements.borrow().is_some() {
                    if let Some(group) = &group {
                        if group.announce(true).await.is_err() {
                            errors.update(|status| status.publish = true).await?;
                        }
                    }
                }
            },
            owner = owners.changed() => {
                match owner { Ok(()) => { retried = false; update = true; }, _ => break }
            },
            state = async { match &mut group {
                Some(group) => {
                    match group.states.changed().await {
                        Ok(()) => group.states.borrow_and_update().clone(),
                        Err(_) => None,
                    }
                },
                None => std::future::pending().await,
            } } => {
                match state.and_then(|m| m.body().deserialize::<(i32, String)>().ok()) {
                    Some((2, _)) => { errors.update(|status| status.publish = false).await?; },
                    Some((3 | 4, _)) => {
                        if !retried { id = endpoint::endpoint_id()?; retried = true; update = true; }
                        else { if let Some(old) = group.take() { old.close().await; } errors.update(|status| status.publish = true).await?; }
                    },
                    None => { if let Some(old) = group.take() { old.close().await; } errors.update(|status| status.publish = true).await?; },
                    _ => {},
                }
            },
        }
    }
    if let Some(group) = group {
        group.close().await;
    }
    Ok(())
}
pub(super) async fn run(
    mut advertisements: watch::Receiver<Option<Advertisement>>,
    mut refreshes: mpsc::Receiver<()>,
    errors: Errors,
    own: watch::Sender<Option<String>>,
    ids: watch::Sender<[u8; 4]>,
) -> Result<()> {
    loop {
        if advertisements.borrow().is_none() {
            own.send_replace(None);
            errors.update(|status| status.publish = false).await?;
            if advertisements.changed().await.is_err() {
                return Ok(());
            }
            continue;
        }
        match tokio::time::timeout(Duration::from_secs(3), Connection::system()).await {
            Ok(Ok(bus)) => {
                while refreshes.try_recv().is_ok() {}
                let _ = connected(
                    &bus,
                    &mut advertisements,
                    &mut refreshes,
                    &errors,
                    &own,
                    &ids,
                )
                .await;
                let _ = bus.close().await;
            }
            _ => {
                errors.update(|status| status.publish = true).await?;
            }
        }
        if advertisements.borrow().is_none() {
            continue;
        }
        // Reconnect only after bus failure; normal availability uses NameOwnerChanged.
        tokio::select! {
            changed = advertisements.changed() => { if changed.is_err() { return Ok(()); } },
            _ = tokio::time::sleep(Duration::from_secs(5)) => {},
        }
    }
}
