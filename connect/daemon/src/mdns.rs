//! KDE Connect discovery over mDNS (`_kdeconnect._udp`) through Avahi.
//!
//! KDE Connect for Android finds peers by mDNS on newer releases and may not
//! answer UDP broadcasts, so Phone Link publishes its own service and browses
//! for phones. Both share the system bus and reconnect when Avahi restarts.
use crate::Result;
use andromeda_connect_proto::IdentityBody;
use std::{
    collections::BTreeSet,
    future::poll_fn,
    net::{Ipv4Addr, SocketAddr, SocketAddrV4},
    time::Duration,
};
use tokio::sync::mpsc;
use zbus::{
    export::futures_core::Stream, fdo, message::Type, Connection, MatchRule, MessageStream,
    OwnedObjectPath, Proxy,
};

const NAME: &str = "org.freedesktop.Avahi";
const SERVICE: &str = "_kdeconnect._udp";
const DOMAIN: &str = "local";
const TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Clone)]
pub struct Peer {
    /// Identity fields taken from the mDNS TXT record; capabilities are filled
    /// in by the TLS handshake.
    pub identity: IdentityBody,
    pub address: SocketAddr,
}

fn txt(identity: &IdentityBody) -> Vec<Vec<u8>> {
    vec![
        format!("type={}", identity.device_type).into_bytes(),
        format!("name={}", identity.device_name).into_bytes(),
        format!("id={}", identity.device_id).into_bytes(),
        format!("protocol={}", identity.protocol_version).into_bytes(),
    ]
}

fn parse_txt(records: &[Vec<u8>], port: u16) -> Option<IdentityBody> {
    let (mut id, mut name, mut kind, mut protocol) = (None, None, None, None);
    for record in records {
        let Ok(record) = std::str::from_utf8(record) else {
            continue;
        };
        let Some((key, value)) = record.split_once('=') else {
            continue;
        };
        match key {
            "id" => id = Some(value.to_owned()),
            "name" => name = Some(value.to_owned()),
            "type" => kind = Some(value.to_owned()),
            "protocol" => protocol = value.parse::<u32>().ok(),
            _ => {}
        }
    }
    if protocol != Some(8) {
        return None;
    }
    let identity = IdentityBody {
        device_id: id?,
        device_name: name?,
        device_type: kind?,
        protocol_version: 8,
        incoming_capabilities: Vec::new(),
        outgoing_capabilities: Vec::new(),
        tcp_port: Some(port),
    };
    identity.validate().ok()?;
    Some(identity)
}

async fn announce(
    group: &Proxy<'static>,
    instance: &str,
    identity: &IdentityBody,
    port: u16,
    reset: bool,
) -> Result<()> {
    tokio::time::timeout(TIMEOUT, async {
        if reset {
            group.call::<_, _, ()>("Reset", &()).await?;
        }
        group
            .call::<_, _, ()>(
                "AddService",
                &(
                    -1i32,
                    -1i32,
                    0u32,
                    instance,
                    SERVICE,
                    DOMAIN,
                    "",
                    port,
                    txt(identity),
                ),
            )
            .await?;
        group.call::<_, _, ()>("Commit", &()).await?;
        Ok::<(), zbus::Error>(())
    })
    .await??;
    Ok(())
}

async fn service(
    bus: &Connection,
    own_id: &str,
    identity: &IdentityBody,
    port: u16,
    peers: &mut mpsc::Sender<Peer>,
) -> Result<()> {
    let dbus = fdo::DBusProxy::new(bus).await?;
    let owner = tokio::time::timeout(TIMEOUT, dbus.get_name_owner(NAME.try_into()?))
        .await??
        .to_string();
    let server = Proxy::new_owned(
        bus.clone(),
        owner.clone(),
        "/",
        "org.freedesktop.Avahi.Server2",
    )
    .await?;

    // Reconnect after an Avahi restart instead of browsing a dead owner.
    let owner_rule = MatchRule::builder()
        .msg_type(Type::Signal)
        .sender("org.freedesktop.DBus")
        .interface("org.freedesktop.DBus")
        .member("NameOwnerChanged")
        .add_arg(NAME)
        .build()?;
    let mut owners =
        MessageStream::for_match_rule(owner_rule, bus, std::num::NonZeroUsize::new(8)).await?;

    let group_path: OwnedObjectPath =
        tokio::time::timeout(TIMEOUT, server.call("EntryGroupNew", &())).await??;
    let group = Proxy::new_owned(
        bus.clone(),
        owner.clone(),
        group_path,
        "org.freedesktop.Avahi.EntryGroup",
    )
    .await?;
    let mut states = group.receive_signal("StateChanged").await?;
    let mut instance = identity.device_id.clone();
    announce(&group, &instance, identity, port, false).await?;
    let mut collisions = 0usize;

    let browser_path: OwnedObjectPath = tokio::time::timeout(
        TIMEOUT,
        server.call(
            "ServiceBrowserPrepare",
            &(-1i32, 0i32, SERVICE, DOMAIN, 0u32),
        ),
    )
    .await??;
    let browser = Proxy::new_owned(
        bus.clone(),
        owner.clone(),
        browser_path.clone(),
        "org.freedesktop.Avahi.ServiceBrowser",
    )
    .await?;
    let browser_rule = MatchRule::builder()
        .msg_type(Type::Signal)
        .sender(owner)
        .path(browser_path)
        .interface("org.freedesktop.Avahi.ServiceBrowser")
        .build()?;
    let mut browser_stream =
        MessageStream::for_match_rule(browser_rule, bus, std::num::NonZeroUsize::new(64)).await?;
    tokio::time::timeout(TIMEOUT, browser.call::<_, _, ()>("Start", &())).await??;

    let mut found = BTreeSet::new();
    loop {
        tokio::select! {
            message = poll_fn(|cx| std::pin::Pin::new(&mut browser_stream).poll_next(cx)) => {
                let Some(Ok(message)) = message else {
                    return Err("Avahi browser ended".into());
                };
                let header = message.header();
                let member = header.member().map(|m| m.as_str()).unwrap_or("");
                if member == "Failure" {
                    return Err("Avahi browser failed".into());
                }
                let Ok(item) = message.body().deserialize::<(i32, i32, String, String, String, u32)>() else {
                    continue;
                };
                if item.1 != 0 || item.3 != SERVICE || item.4 != DOMAIN {
                    continue;
                }
                let key = (item.2.clone(), item.0);
                if member == "ItemRemove" {
                    found.remove(&key);
                    continue;
                }
                if member != "ItemNew" || item.2 == own_id || !found.insert(key) {
                    continue;
                }
                type Resolved = (
                    i32,
                    i32,
                    String,
                    String,
                    String,
                    String,
                    i32,
                    String,
                    u16,
                    Vec<Vec<u8>>,
                    u32,
                );
                let answer: Resolved = match tokio::time::timeout(
                    TIMEOUT,
                    server.call(
                        "ResolveService",
                        &(item.0, item.1, &item.2, &item.3, &item.4, 0i32, 0u32),
                    ),
                )
                .await
                {
                    Ok(Ok(answer)) => answer,
                    Ok(Err(_)) | Err(_) => {
                        found.remove(&(item.2, item.0));
                        continue;
                    }
                };
                let (
                    interface,
                    protocol,
                    name,
                    kind,
                    domain,
                    _,
                    address_protocol,
                    address,
                    port,
                    txt,
                    _,
                ) = answer;
                if (interface, protocol, &name, &kind, &domain)
                    != (item.0, item.1, &item.2, &item.3, &item.4)
                    || address_protocol != 0
                    || !(1716..=1764).contains(&port)
                {
                    continue;
                }
                let Ok(address) = address.parse::<Ipv4Addr>() else { continue };
                let Some(identity) = parse_txt(&txt, port) else { continue };
                if identity.device_id == own_id {
                    continue;
                }
                if peers
                    .send(Peer {
                        identity,
                        address: SocketAddr::V4(SocketAddrV4::new(address, port)),
                    })
                    .await
                    .is_err()
                {
                    return Ok(());
                }
            }
            state = poll_fn(|cx| std::pin::Pin::new(&mut states).poll_next(cx)) => {
                let Some(message) = state else {
                    return Err("Avahi entry group ended".into());
                };
                let Ok((state, _)) = message.body().deserialize::<(i32, String)>() else {
                    continue;
                };
                match state {
                    2 => collisions = 0,
                    3 | 4 => {
                        if collisions >= 3 {
                            return Err("Avahi publication failed".into());
                        }
                        collisions += 1;
                        let alternative: String = tokio::time::timeout(
                            TIMEOUT,
                            server.call("GetAlternativeServiceName", &(instance.as_str(),)),
                        )
                        .await??;
                        instance = alternative;
                        announce(&group, &instance, identity, port, true).await?;
                    }
                    _ => {}
                }
            }
            message = poll_fn(|cx| std::pin::Pin::new(&mut owners).poll_next(cx)) => {
                match message {
                    Some(Ok(_)) | None => return Ok(()),
                    Some(Err(_)) => return Err("Avahi owner watch ended".into()),
                }
            }
        }
    }
}

pub async fn run(mut identity: IdentityBody, port: u16, mut peers: mpsc::Sender<Peer>) -> Result<()> {
    identity.tcp_port = Some(port);
    let own_id = identity.device_id.clone();
    loop {
        if peers.is_closed() {
            return Ok(());
        }
        match tokio::time::timeout(TIMEOUT, Connection::system()).await {
            Ok(Ok(bus)) => {
                let _ = service(&bus, &own_id, &identity, port, &mut peers).await;
                let _ = bus.close().await;
            }
            _ => {}
        }
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(5)) => {},
            _ = peers.closed() => return Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity() -> IdentityBody {
        IdentityBody {
            device_id: "a".repeat(32),
            device_name: "Andromeda".into(),
            device_type: "laptop".into(),
            protocol_version: 8,
            incoming_capabilities: vec![],
            outgoing_capabilities: vec![],
            tcp_port: Some(1716),
        }
    }

    #[test]
    fn txt_round_trip_keeps_the_identity_fields() {
        let identity = identity();
        let parsed = parse_txt(&txt(&identity), 1716).unwrap();
        assert_eq!(parsed.device_id, identity.device_id);
        assert_eq!(parsed.device_name, identity.device_name);
        assert_eq!(parsed.device_type, identity.device_type);
        assert_eq!(parsed.protocol_version, 8);
        assert_eq!(parsed.tcp_port, Some(1716));
        assert!(parsed.incoming_capabilities.is_empty());
    }

    #[test]
    fn txt_ignores_unknown_keys_and_rejects_incomplete_records() {
        let mut records = txt(&identity());
        records.push(b"unknown=value".to_vec());
        records.push(b"junk".to_vec());
        assert!(parse_txt(&records, 1716).is_some());
        records.retain(|record| !record.starts_with(b"id="));
        assert!(parse_txt(&records, 1716).is_none());
        let mut records = txt(&identity());
        records.retain(|record| !record.starts_with(b"protocol="));
        assert!(parse_txt(&records, 1716).is_none());
    }
}
