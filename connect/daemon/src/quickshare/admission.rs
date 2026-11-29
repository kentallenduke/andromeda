use std::{
    collections::HashMap,
    net::Ipv4Addr,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{OwnedSemaphorePermit, Semaphore},
    time::Instant,
};

const COOLDOWN: Duration = Duration::from_secs(10);

#[derive(Clone, PartialEq, Eq, Hash)]
pub(super) enum PeerKey {
    Lan(Ipv4Addr),
    Bluetooth(String),
    BleL2cap([u8; 6]),
}

enum State {
    Pending,
    CoolingDown(Instant),
}

type Peers = Arc<Mutex<HashMap<PeerKey, State>>>;

#[derive(Clone)]
pub(super) struct IncomingLimit {
    slots: Arc<Semaphore>,
    peers: Peers,
}

impl IncomingLimit {
    pub fn new(capacity: usize) -> Self {
        Self {
            slots: Arc::new(Semaphore::new(capacity)),
            peers: Peers::default(),
        }
    }

    pub fn try_acquire(&self, peer: PeerKey) -> Option<(PendingOffer, OwnedSemaphorePermit)> {
        let mut peers = self.peers.lock().ok()?;
        let now = Instant::now();
        peers.retain(|_, state| match state {
            State::Pending => true,
            State::CoolingDown(until) => *until > now,
        });
        if peers.contains_key(&peer) {
            return None;
        }
        let permit = self.slots.clone().try_acquire_owned().ok()?;
        peers.insert(peer.clone(), State::Pending);
        Some((
            PendingOffer {
                peers: self.peers.clone(),
                peer,
                cooldown: None,
            },
            permit,
        ))
    }

    #[cfg(test)]
    pub fn available_permits(&self) -> usize {
        self.slots.available_permits()
    }
}

// The session drops this at consent or on an early exit. Its semaphore permit
// lives separately and covers the entire transfer.
pub(super) struct PendingOffer {
    peers: Peers,
    peer: PeerKey,
    cooldown: Option<Instant>,
}

impl PendingOffer {
    pub fn cool_down(mut self) {
        self.cooldown = Instant::now().checked_add(COOLDOWN);
    }
}

impl Drop for PendingOffer {
    fn drop(&mut self) {
        if let Ok(mut peers) = self.peers.lock() {
            if let Some(until) = self.cooldown {
                peers.insert(self.peer.clone(), State::CoolingDown(until));
            } else {
                peers.remove(&self.peer);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_peers_and_active_transfers_share_the_global_slots() {
        let limit = IncomingLimit::new(4);
        let lan = PeerKey::Lan(Ipv4Addr::LOCALHOST);
        let bluetooth = PeerKey::Bluetooth("dev_00_11_22_33_44_55".into());
        let (pending, permit) = limit.try_acquire(lan.clone()).unwrap();
        assert!(limit.try_acquire(lan.clone()).is_none());
        assert_eq!(limit.available_permits(), 3);
        let failed = limit.try_acquire(bluetooth.clone()).unwrap();
        assert!(limit.try_acquire(bluetooth.clone()).is_none());
        drop(failed);
        let _retry = limit.try_acquire(bluetooth).unwrap();

        // Consent releases the peer while the accepted transfer still holds a slot.
        drop(pending);
        let _new_offer = limit.try_acquire(lan).unwrap();
        let l2cap = PeerKey::BleL2cap([0, 1, 2, 3, 4, 5]);
        let _fourth = limit.try_acquire(l2cap.clone()).unwrap();
        assert!(limit.try_acquire(l2cap).is_none());
        let fifth = PeerKey::Lan(Ipv4Addr::new(127, 0, 0, 3));
        assert!(limit.try_acquire(fifth.clone()).is_none());
        drop(permit);
        assert!(limit.try_acquire(fifth).is_some());
    }

    #[tokio::test(start_paused = true)]
    async fn cooldown_is_per_peer_and_expires_after_ten_seconds() {
        let limit = IncomingLimit::new(4);
        let peer = PeerKey::BleL2cap([0, 1, 2, 3, 4, 5]);
        let (pending, permit) = limit.try_acquire(peer.clone()).unwrap();
        pending.cool_down();
        drop(permit);
        assert!(limit.try_acquire(peer.clone()).is_none());
        let other = PeerKey::Lan(Ipv4Addr::new(127, 0, 0, 2));
        assert!(limit.try_acquire(other).is_some());
        tokio::time::advance(Duration::from_millis(9999)).await;
        assert!(limit.try_acquire(peer.clone()).is_none());
        tokio::time::advance(Duration::from_millis(1)).await;
        assert!(limit.try_acquire(peer).is_some());
    }
}
