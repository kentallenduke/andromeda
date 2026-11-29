use crate::features::notifications::MAX_LIVE;
use std::{
    collections::{BTreeMap, VecDeque},
    sync::Arc,
    time::Duration,
};
use tokio::time::Instant;
use zbus::{proxy::MethodFlags, Connection, OwnedVariant, Variant};

pub const APP_ID: &str = "org.gnome.Andromeda.Phone";
pub type Dict = BTreeMap<String, OwnedVariant>;
pub fn value<'a>(v: impl Into<Variant<'a>>) -> OwnedVariant {
    v.into()
        .try_into_owned()
        .expect("notification contains no FDs")
}
pub fn target(device: &str, action: &str, parameter: Option<OwnedVariant>) -> OwnedVariant {
    value((
        device,
        action,
        parameter.is_some(),
        parameter.unwrap_or_else(|| value("")),
    ))
}
pub fn button(label: &str, device: &str, action: &str, parameter: Option<OwnedVariant>) -> Dict {
    BTreeMap::from([
        ("label".into(), value(label)),
        ("action".into(), value("app.device")),
        ("target".into(), target(device, action, parameter)),
    ])
}
#[derive(Clone)]
pub struct Notification {
    pub id: String,
    pub fields: Dict,
    icon: Option<Arc<[u8]>>,
}
impl Notification {
    pub fn new(
        device: &str,
        remote: &str,
        title: &str,
        body: &str,
        app: &str,
        priority: &str,
    ) -> Self {
        Self {
            id: format!("{device}|{remote}"),
            icon: None,
            fields: BTreeMap::from([
                ("title".into(), value(title)),
                ("body".into(), value(body)),
                (
                    "category".into(),
                    value(format!("x-andromeda-phone-app:{app}")),
                ),
                ("priority".into(), value(priority)),
                (
                    "icon".into(),
                    value(("themed", value(vec!["phone-symbolic"]))),
                ),
            ]),
        }
    }
    pub fn buttons(&mut self, buttons: Vec<Dict>) {
        self.fields.insert("buttons".into(), value(buttons));
    }
    pub fn icon(&mut self, bytes: Vec<u8>) {
        self.icon = Some(bytes.into());
    }
}

const POST_INTERVAL: Duration = Duration::from_millis(125);

struct DevicePosts {
    next: Instant,
    pending: VecDeque<Notification>,
}

#[derive(Default)]
struct Posts(BTreeMap<String, DevicePosts>);

impl Posts {
    fn queue(&mut self, notification: &Notification, now: Instant) {
        self.0
            .retain(|_, posts| !posts.pending.is_empty() || posts.next > now);
        let device = notification.id.split_once('|').unwrap().0;
        let posts = self.0.entry(device.into()).or_insert_with(|| DevicePosts {
            next: now,
            pending: VecDeque::new(),
        });
        if let Some(queued) = posts.pending.iter_mut().find(|n| n.id == notification.id) {
            *queued = notification.clone();
        } else {
            if posts.pending.len() == MAX_LIVE {
                posts.pending.pop_front();
            }
            posts.pending.push_back(notification.clone());
        }
    }

    fn deadline(&self) -> Option<Instant> {
        self.0
            .values()
            .filter(|p| !p.pending.is_empty())
            .map(|p| p.next)
            .min()
    }

    fn take_due(&mut self, now: Instant) -> Option<Notification> {
        let posts = self
            .0
            .values_mut()
            .filter(|p| !p.pending.is_empty() && p.next <= now)
            .min_by_key(|p| p.next)?;
        posts.pending.pop_front()
    }

    fn posted(&mut self, id: &str, now: Instant) {
        let device = id.split_once('|').unwrap().0;
        self.0.get_mut(device).unwrap().next = now + POST_INTERVAL;
    }
}

pub struct Tray {
    connection: Connection,
    pub active: bool,
    posted: VecDeque<String>,
    posts: Posts,
    /// Withdrawals Shell didn't confirm; retried when org.gtk.Notifications gets an owner,
    /// so persisted phone notifications never outlive the link.
    unconfirmed: VecDeque<String>,
    failed_add: bool,
    failed_remove: bool,
}
impl Tray {
    pub fn new(connection: Connection) -> Self {
        Self {
            connection,
            active: false,
            posted: VecDeque::new(),
            posts: Posts::default(),
            unconfirmed: VecDeque::new(),
            failed_add: false,
            failed_remove: false,
        }
    }
    pub fn contains(&self, id: &str) -> bool {
        self.posted.iter().any(|posted| posted == id)
            || self
                .posts
                .0
                .get(id.split_once('|').unwrap().0)
                .is_some_and(|posts| posts.pending.iter().any(|n| n.id == id))
    }
    pub fn queue(&mut self, notification: &Notification) {
        if self.active {
            self.posts.queue(notification, Instant::now());
        }
    }
    pub fn deadline(&self) -> Option<Instant> {
        self.posts.deadline()
    }
    pub async fn post_due(&mut self) {
        if let Some(notification) = self.posts.take_due(Instant::now()) {
            self.post(&notification).await;
            self.posts.posted(&notification.id, Instant::now());
        }
    }
    pub async fn post(&mut self, notification: &Notification) {
        if !self.active {
            return;
        }
        // Track even a failed call: a timeout may mean Shell received it but did not reply.
        if !self.posted.contains(&notification.id) {
            let device = notification.id.split_once('|').unwrap().0;
            if let Some(oldest) = oldest_at_limit(&self.posted, device) {
                self.remove_posted(&oldest).await;
            }
            self.posted.push_back(notification.id.clone());
        }
        let mut fields = std::borrow::Cow::Borrowed(&notification.fields);
        if let Some(bytes) = &notification.icon {
            fields
                .to_mut()
                .insert("icon".into(), value(("bytes", value(bytes.as_ref()))));
        }
        let call = async {
            let proxy = zbus::Proxy::new(
                &self.connection,
                "org.gtk.Notifications",
                "/org/gtk/Notifications",
                "org.gtk.Notifications",
            )
            .await?;
            proxy
                .call_with_flags::<_, _, ()>(
                    "AddNotification",
                    MethodFlags::NO_AUTO_START,
                    &(APP_ID, &notification.id, fields.as_ref()),
                )
                .await
        };
        match tokio::time::timeout(Duration::from_secs(1), call).await {
            Ok(Ok(_)) => {
                // A confirmed repost supersedes any unconfirmed withdrawal for this ID.
                self.unconfirmed.retain(|id| id != &notification.id);
            }
            _ if !self.failed_add => {
                self.failed_add = true;
                tracing::debug!("phone notification post unavailable");
            }
            _ => {}
        }
    }
    pub async fn remove(&mut self, id: &str) {
        if let Some(posts) = self.posts.0.get_mut(id.split_once('|').unwrap().0) {
            posts.pending.retain(|n| n.id != id);
        }
        self.remove_posted(id).await;
    }
    async fn remove_posted(&mut self, id: &str) {
        let Some(index) = self.posted.iter().position(|posted| posted == id) else {
            return;
        };
        self.posted.remove(index);
        if !self.withdraw(id).await {
            self.unconfirm(id);
        }
    }
    fn unconfirm(&mut self, id: &str) {
        if self.unconfirmed.iter().any(|pending| pending == id) {
            return;
        }
        if self.unconfirmed.len() >= MAX_UNCONFIRMED {
            self.unconfirmed.pop_front();
        }
        self.unconfirmed.push_back(id.into());
    }
    /// Shell's notification service (re)appeared: send the withdrawals it missed.
    pub async fn retry_withdrawals(&mut self) {
        for id in std::mem::take(&mut self.unconfirmed) {
            if !self.withdraw(&id).await {
                self.unconfirm(&id);
            }
        }
    }
    async fn withdraw(&mut self, id: &str) -> bool {
        let call = async {
            let proxy = zbus::Proxy::new(
                &self.connection,
                "org.gtk.Notifications",
                "/org/gtk/Notifications",
                "org.gtk.Notifications",
            )
            .await?;
            proxy
                .call_with_flags::<_, _, ()>(
                    "RemoveNotification",
                    MethodFlags::NO_AUTO_START,
                    &(APP_ID, id),
                )
                .await
        };
        let ok = matches!(
            tokio::time::timeout(Duration::from_secs(1), call).await,
            Ok(Ok(_))
        );
        if !ok && !self.failed_remove {
            self.failed_remove = true;
            tracing::debug!("phone notification withdrawal unavailable");
        }
        ok
    }
    pub async fn clear(&mut self) {
        for posts in self.posts.0.values_mut() {
            posts.pending.clear();
        }
        for id in self.posted.clone() {
            self.remove_posted(&id).await;
        }
    }
    pub async fn clear_device(&mut self, device: &str) {
        if let Some(posts) = self.posts.0.get_mut(device) {
            posts.pending.clear();
        }
        let prefix = format!("{device}|");
        for id in self
            .posted
            .clone()
            .into_iter()
            .filter(|id| id.starts_with(&prefix))
        {
            self.remove_posted(&id).await;
        }
    }
}

const MAX_UNCONFIRMED: usize = 1024;

fn oldest_at_limit(posted: &VecDeque<String>, device: &str) -> Option<String> {
    let prefix = format!("{device}|");
    let mut ids = posted.iter().filter(|id| id.starts_with(&prefix));
    let oldest = ids.next()?;
    (ids.count() + 1 >= MAX_LIVE).then(|| oldest.clone())
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn latest_update_wins_with_independent_device_rates_and_no_idle_deadline() {
        let mut posts = Posts::default();
        let now = Instant::now();
        let notification =
            |device, remote, title| Notification::new(device, remote, title, "", "App", "normal");
        assert_eq!(posts.deadline(), None);
        posts.queue(&notification("a", "one", "old"), now);
        posts.queue(&notification("a", "two", "other"), now);
        posts.queue(&notification("a", "one", "latest"), now);
        posts.queue(&notification("b", "one", "another device"), now);
        let first = posts.take_due(now).unwrap();
        assert_eq!(first.id, "a|one");
        assert_eq!(<&str>::try_from(&first.fields["title"]).unwrap(), "latest");
        // A slow Add must not let this device immediately send another update.
        let finished = now + POST_INTERVAL;
        posts.posted(&first.id, finished);
        let other = posts.take_due(finished).unwrap();
        assert_eq!(other.id, "b|one");
        posts.posted(&other.id, finished);
        assert!(posts.take_due(now).is_none());
        assert!(posts.take_due(finished).is_none());
        let next = finished + POST_INTERVAL;
        assert_eq!(posts.deadline(), Some(next));
        assert_eq!(posts.take_due(next).unwrap().id, "a|two");
        assert_eq!(posts.deadline(), None);
    }

    #[test]
    fn burst_keeps_at_most_the_live_limit_pending() {
        let mut posts = Posts::default();
        let now = Instant::now();
        for i in 0..=MAX_LIVE {
            posts.queue(
                &Notification::new("a", &i.to_string(), "", "", "App", "normal"),
                now,
            );
        }
        assert_eq!(posts.0["a"].pending.len(), MAX_LIVE);
        assert_eq!(posts.take_due(now).unwrap().id, "a|1");
    }

    #[tokio::test]
    async fn withdrawal_cancels_pending_posts_and_disarms_the_deadline() {
        let (channel, _peer) = zbus::connection::socket::Channel::pair();
        let connection =
            zbus::connection::Builder::authenticated_socket(channel, zbus::Guid::generate())
                .p2p()
                .build()
                .await
                .unwrap();
        let mut tray = Tray::new(connection);
        tray.active = true;
        for device in ["a", "b"] {
            tray.queue(&Notification::new(device, "one", "", "", "App", "normal"));
        }
        tray.remove("a|one").await;
        assert!(!tray.contains("a|one"));
        assert!(tray.contains("b|one"));
        assert!(tray.deadline().is_some());
        tray.clear_device("b").await;
        assert!(!tray.contains("b|one"));
        assert_eq!(tray.deadline(), None);
    }

    #[derive(Default)]
    struct TestNotifications(Mutex<Vec<(String, Option<String>)>>);

    #[zbus::interface(name = "org.gtk.Notifications")]
    impl TestNotifications {
        fn add_notification(&self, _app: &str, id: &str, fields: Dict) {
            let title = <&str>::try_from(&fields["title"]).unwrap();
            self.0.lock().unwrap().push((id.into(), Some(title.into())));
        }

        fn remove_notification(&self, _app: &str, id: &str) -> zbus::fdo::Result<()> {
            self.0.lock().unwrap().push((id.into(), None));
            if id == "a|0" {
                return Err(zbus::fdo::Error::Failed("unconfirmed withdrawal".into()));
            }
            Ok(())
        }
    }

    #[tokio::test]
    async fn capacity_eviction_preserves_a_queued_update_for_the_evicted_id() {
        let path = "/org/gtk/Notifications";
        let (client, server) = zbus::connection::socket::Channel::pair();
        let guid = zbus::Guid::generate();
        let server = zbus::connection::Builder::authenticated_socket(server, guid.clone())
            .p2p()
            .serve_at(path, TestNotifications::default())
            .build()
            .await
            .unwrap();
        let client = zbus::connection::Builder::authenticated_socket(client, guid)
            .p2p()
            .build()
            .await
            .unwrap();
        let mut tray = Tray::new(client);
        tray.active = true;
        tray.posted = (0..MAX_LIVE).map(|n| format!("a|{n}")).collect();
        tray.queue(&Notification::new("a", "new", "New", "", "App", "normal"));
        tray.queue(&Notification::new("a", "0", "Latest", "", "App", "normal"));

        tray.post_due().await;
        assert_eq!(tray.posted.len(), MAX_LIVE);
        assert!(!tray.posted.iter().any(|id| id == "a|0"));
        assert!(tray.contains("a|0"));
        assert_eq!(tray.unconfirmed.front().map(String::as_str), Some("a|0"));

        tokio::time::sleep_until(tray.deadline().unwrap()).await;
        tray.post_due().await;
        assert_eq!(tray.posted.len(), MAX_LIVE);
        assert_eq!(tray.posted.back().map(String::as_str), Some("a|0"));
        assert_eq!(tray.deadline(), None);
        tray.retry_withdrawals().await;
        assert!(tray.unconfirmed.is_empty());

        let service = server
            .object_server()
            .interface::<_, TestNotifications>(path)
            .await
            .unwrap();
        assert_eq!(
            service.get().await.0.lock().unwrap().as_slice(),
            [
                ("a|0".into(), None),
                ("a|new".into(), Some("New".into())),
                ("a|1".into(), None),
                ("a|0".into(), Some("Latest".into())),
            ]
        );
    }

    #[test]
    fn total_notification_limit_is_per_device_and_includes_feature_alerts() {
        let mut ids: VecDeque<_> = (0..63).map(|n| format!("a|{n}")).collect();
        ids.push_front("b|call".into());
        assert!(oldest_at_limit(&ids, "a").is_none());
        ids.push_back("a|battery-low".into());
        assert_eq!(oldest_at_limit(&ids, "a").as_deref(), Some("a|0"));
        assert!(oldest_at_limit(&ids, "b").is_none());
    }
}
