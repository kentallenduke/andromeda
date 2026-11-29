use crate::{
    dbus::{Action, Command, Handle},
    features::notifications,
    tray::{self, value, Notification},
};
use std::{
    collections::BTreeMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use zbus::{fdo, interface, OwnedVariant};

pub const PATH: &str = "/org/gnome/Andromeda/Phone";
#[derive(Clone, Debug)]
pub enum PhoneAction {
    Close(String),
    Reply(String, String),
    Activate(String, String),
    Mute,
    Ring,
}
pub fn invalid() -> fdo::Error {
    fdo::Error::InvalidArgs("invalid phone action or target".into())
}
// Pair buttons necessarily target an unpaired device, but only a current
// incoming, key-bound request may use that exception.
pub fn eligible(action: &Action, paired: bool, linked: bool, incoming: bool) -> bool {
    linked && (paired || incoming && matches!(action, Action::Accept(_) | Action::Reject))
}
pub fn parse(name: &str, mut parameters: Vec<OwnedVariant>) -> fdo::Result<(String, Action)> {
    if name != "device" || parameters.len() != 1 {
        return Err(invalid());
    }
    if parameters[0].value_signature().to_string() != "(ssbv)" {
        return Err(invalid());
    }
    let (id, name, has, parameter): (String, String, bool, OwnedVariant) =
        parameters.remove(0).try_into().map_err(|_| invalid())?;
    let parameter = match zbus::Variant::from(parameter) {
        zbus::Variant::Variant(inner) => (*inner).try_into_owned().map_err(|_| invalid())?,
        _ => return Err(invalid()),
    };
    andromeda_connect_proto::validate_device_id(&id).map_err(|_| invalid())?;
    let no_parameter = || !has && <&str>::try_from(&parameter).ok() == Some("");
    let action = match name.as_str() {
        "acceptPair" if has => Action::Accept(String::try_from(parameter).map_err(|_| invalid())?),
        "rejectPair" if no_parameter() => Action::Reject,
        "ring" if no_parameter() => Action::Phone(PhoneAction::Ring),
        "muteCall" if no_parameter() => Action::Phone(PhoneAction::Mute),
        "closeNotification" if has => {
            let remote = String::try_from(parameter).map_err(|_| invalid())?;
            if !notifications::valid_id(&remote) {
                return Err(invalid());
            }
            Action::Phone(PhoneAction::Close(remote))
        }
        "replyNotification" if has => {
            if parameter.value_signature().to_string() != "(ssa{ss})" {
                return Err(invalid());
            }
            let (reply, text, metadata): (String, String, BTreeMap<String, String>) =
                parameter.try_into().map_err(|_| invalid())?;
            if !notifications::uuid(&reply)
                || !(1..=4096).contains(&text.chars().count())
                || !metadata.is_empty()
            {
                return Err(invalid());
            }
            Action::Phone(PhoneAction::Reply(reply, text))
        }
        "activateNotification" if has => {
            if parameter.value_signature().to_string() != "(ss)" {
                return Err(invalid());
            }
            let (remote, action): (String, String) = parameter.try_into().map_err(|_| invalid())?;
            if !notifications::valid_id(&remote) || action.chars().count() > 64 {
                return Err(invalid());
            }
            Action::Phone(PhoneAction::Activate(remote, action))
        }
        _ => return Err(invalid()),
    };
    Ok((id, action))
}
pub struct App {
    pub handle: Handle,
    pub active: Arc<AtomicBool>,
}
#[interface(name = "org.freedesktop.Application")]
impl App {
    async fn activate_action(
        &self,
        action_name: &str,
        parameter: Vec<OwnedVariant>,
        _platform_data: BTreeMap<String, OwnedVariant>,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] connection: &zbus::Connection,
    ) -> fdo::Result<()> {
        crate::callers::authorize(connection, Some(&header)).await?;
        let (id, action) = parse(action_name, parameter)?;
        if matches!(action, Action::Accept(_)) {
            crate::callers::authorize_shell(connection, Some(&header)).await?;
        }
        if !self.active.load(Ordering::Relaxed) {
            return Err(invalid());
        }
        self.handle
            .call(|reply| Command::App(id, action, reply))
            .await
    }
    async fn activate(
        &self,
        _platform_data: BTreeMap<String, OwnedVariant>,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] connection: &zbus::Connection,
    ) -> fdo::Result<()> {
        crate::callers::authorize(connection, Some(&header)).await
    }
    async fn open(
        &self,
        _uris: Vec<String>,
        _platform_data: BTreeMap<String, OwnedVariant>,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] connection: &zbus::Connection,
    ) -> fdo::Result<()> {
        crate::callers::authorize(connection, Some(&header)).await
    }
}
pub fn pair_request(id: &str, name: &str, key: &str) -> Notification {
    let mut n = Notification::new(
        id,
        "pair-request",
        &format!("Pair with {name}?"),
        &format!("Verification key: {key}"),
        "Pairing",
        "normal",
    );
    n.buttons(vec![
        tray::button("Accept", id, "acceptPair", Some(value(key))),
        tray::button("Reject", id, "rejectPair", None),
    ]);
    n
}
#[cfg(test)]
mod tests {
    use super::*;
    fn target(name: &str, p: Option<OwnedVariant>) -> Vec<OwnedVariant> {
        vec![tray::target(&"a".repeat(32), name, p)]
    }
    #[test]
    fn strict_action_shapes_and_rejections() {
        assert!(parse("device", target("ring", None)).is_ok());
        assert!(parse("device", target("rejectPair", None)).is_ok());
        assert!(parse("device", target("acceptPair", Some(value("ABCDEF12")))).is_ok());
        let reply = "12345678-1234-4123-8123-123456789abc";
        assert!(parse(
            "device",
            target(
                "replyNotification",
                Some(value((reply, "hello", BTreeMap::<String, String>::new())))
            )
        )
        .is_ok());
        for parameters in [
            vec![],
            vec![value("bad")],
            vec![value(("short",))],
            vec![value(("a".repeat(32), "ring", false, value(""), "extra"))],
            target("activateNotification", Some(value(("one",)))),
            target("bogus", None),
            target("ring", Some(value(""))),
            target("closeNotification", Some(value(2u32))),
            target(
                "replyNotification",
                Some(value((reply, "", BTreeMap::<String, String>::new()))),
            ),
            target(
                "replyNotification",
                Some(value((
                    reply,
                    "x".repeat(4097),
                    BTreeMap::<String, String>::new(),
                ))),
            ),
        ] {
            assert!(matches!(
                parse("device", parameters),
                Err(fdo::Error::InvalidArgs(_))
            ));
        }
        assert!(parse("unknown", target("ring", None)).is_err());
    }
    #[test]
    fn only_current_pair_requests_may_act_while_unpaired() {
        for action in [
            Action::Phone(PhoneAction::Ring),
            Action::Phone(PhoneAction::Mute),
            Action::Accept("12345678".into()),
            Action::Reject,
        ] {
            assert!(!eligible(&action, true, false, true));
            assert!(!eligible(&action, false, true, false));
            assert!(eligible(&action, true, true, false));
            assert_eq!(
                eligible(&action, false, true, true),
                matches!(action, Action::Accept(_) | Action::Reject)
            );
        }
    }
    #[test]
    fn application_envelope_round_trips_on_the_wire_without_a_bus() {
        let parameters = target(
            "replyNotification",
            Some(value((
                "12345678-1234-4123-8123-123456789abc",
                "reply",
                BTreeMap::<String, String>::new(),
            ))),
        );
        let message = zbus::Message::method_call(PATH, "ActivateAction")
            .interface("org.freedesktop.Application")
            .build(&(
                "device",
                parameters,
                BTreeMap::<String, OwnedVariant>::new(),
            ))
            .unwrap();
        let (name, parameters, _platform): (
            String,
            Vec<OwnedVariant>,
            BTreeMap<String, OwnedVariant>,
        ) = message.body().deserialize().unwrap();
        let (_, action) = parse(&name, parameters).unwrap();
        assert!(matches!(action,Action::Phone(PhoneAction::Reply(_,text)) if text == "reply"));
    }
}
