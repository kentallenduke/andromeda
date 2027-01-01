use andromeda_connect_quickshare::{self as qs, coc, framing};
use std::{
    fmt, io,
    sync::{Arc, Mutex, PoisonError},
};
use tokio::time::Instant;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Direction {
    In,
    Out,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Reason {
    PeerEof,
    PeerDisconnect,
    ReadError,
    WriteError,
    OversizedFrame(Direction),
    BadFrame(&'static str),
    CocFrame(coc::DecodeError),
    TruncatedSdu,
    SetupError,
    SetupTimeout,
    WriteTimeout,
    FlushTimeout,
    ReadIdle,
    SessionError(&'static str),
    SessionEnded,
    Cancelled,
}

impl Reason {
    fn label(self) -> &'static str {
        match self {
            Self::PeerEof => "peer-eof",
            Self::PeerDisconnect => "peer-disconnect",
            Self::ReadError => "read-error",
            Self::WriteError => "write-error",
            Self::OversizedFrame(_) => "oversized-frame",
            Self::BadFrame(_) | Self::CocFrame(_) => "bad-frame",
            Self::TruncatedSdu => "truncated-sdu",
            Self::SetupError => "setup-error",
            Self::SetupTimeout => "setup-timeout",
            Self::WriteTimeout => "write-timeout",
            Self::FlushTimeout => "flush-timeout",
            Self::ReadIdle => "read-idle",
            Self::SessionError(_) => "session-error",
            Self::SessionEnded => "session-ended",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn read(error: &io::Error) -> Self {
        match error.kind() {
            io::ErrorKind::UnexpectedEof => Self::PeerEof,
            _ => Self::ReadError,
        }
    }

    pub fn frame(error: qs::Error, detail: &'static str) -> Self {
        match error {
            framing::OVERSIZED => Self::OversizedFrame(Direction::In),
            _ => Self::BadFrame(detail),
        }
    }

    pub fn decoder(error: coc::DecodeError) -> Self {
        match error {
            coc::DecodeError::Oversized => Self::OversizedFrame(Direction::In),
            _ => Self::CocFrame(error),
        }
    }

    pub fn outgoing(error: &io::Error) -> Self {
        match error
            .get_ref()
            .and_then(|error| error.downcast_ref::<qs::Error>())
        {
            Some(&framing::OVERSIZED) => Self::OversizedFrame(Direction::Out),
            _ => Self::BadFrame("outgoing"),
        }
    }

    pub fn session(error: &(dyn std::error::Error + 'static)) -> Self {
        if error.is::<OutgoingOversized>() {
            return Self::OversizedFrame(Direction::Out);
        }
        match error.downcast_ref::<qs::Error>() {
            Some(&framing::OVERSIZED) => Self::OversizedFrame(Direction::In),
            Some(&framing::EMPTY) | Some(qs::Error("invalid protobuf")) => {
                Self::BadFrame("session")
            }
            Some(qs::Error("read-idle")) => Self::ReadIdle,
            Some(qs::Error("handshake-timeout")) => Self::SetupTimeout,
            Some(qs::Error("peer-canceled" | "base disconnected")) => Self::Cancelled,
            Some(qs::Error(step)) => Self::SessionError(step),
            None if error.is::<io::Error>() => Self::SessionError("io"),
            None => Self::SessionError("protocol"),
        }
    }
}

impl fmt::Display for Reason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.label())?;
        match *self {
            Self::OversizedFrame(Direction::In) => f.write_str(" in"),
            Self::OversizedFrame(Direction::Out) => f.write_str(" out"),
            Self::BadFrame(detail) => write!(f, ": {detail}"),
            Self::SessionError(step) => write!(f, ": {step}"),
            Self::CocFrame(error) => {
                write!(f, ": {}", error.label())?;
                if let coc::DecodeError::ControlKind(Some(kind), _) = error {
                    write!(f, " {kind}")?;
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }
}

#[derive(Debug)]
struct OutgoingOversized;

impl fmt::Display for OutgoingOversized {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        framing::OVERSIZED.fmt(f)
    }
}

impl std::error::Error for OutgoingOversized {}

pub(super) fn outgoing_frame_error(error: qs::Error) -> Box<dyn std::error::Error + Send + Sync> {
    match error {
        framing::OVERSIZED => OutgoingOversized.into(),
        _ => error.into(),
    }
}

#[derive(Clone, Default)]
pub(super) struct Cause(Arc<Mutex<Option<Reason>>>);

impl Cause {
    pub fn record(&self, reason: Reason) {
        // Keep the failure that started teardown if cleanup observes another.
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get_or_insert(reason);
    }

    pub fn reason(&self) -> Reason {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .unwrap_or(Reason::Cancelled)
    }
}

// Only the socket owner logs. Session code and the other I/O direction can
// report causes without keeping the socket open or emitting a second line.
pub(super) struct CloseLog {
    transport: &'static str,
    pub cause: Cause,
    stats: Option<Mutex<LinkStats>>,
}

impl CloseLog {
    pub fn new(transport: &'static str) -> Self {
        Self {
            transport,
            cause: Cause::default(),
            stats: (transport == "l2cap").then(Mutex::default),
        }
    }

    pub fn record_stats(&self, update: impl FnOnce(&mut LinkStats)) {
        if let Some(stats) = &self.stats {
            update(&mut stats.lock().unwrap_or_else(PoisonError::into_inner));
        }
    }
}

impl Drop for CloseLog {
    fn drop(&mut self) {
        let reason = self.cause.reason();
        if let Some(stats) = &mut self.stats {
            tracing::info!("quick share: l2cap link closed ({reason})");
            let stats = stats.get_mut().unwrap_or_else(PoisonError::into_inner);
            tracing::info!("{stats}");
            if let Reason::CocFrame(error) = reason {
                if let Some(prefix) = error.control_prefix() {
                    tracing::info!(
                        "quick share: l2cap control prefix {prefix} outer size {}",
                        prefix.outer_size
                    );
                }
            }
        } else {
            let transport = self.transport;
            if matches!(reason, Reason::SessionError(_)) {
                tracing::info!("quick share: {transport} link closed ({reason})");
            } else {
                let reason = reason.label();
                tracing::info!("quick share: {transport} link closed ({reason})");
            }
        }
    }
}

#[derive(Default)]
pub(super) struct LinkStats {
    // Frame counts are for complete CoC messages. Bytes include headers and partial I/O.
    in_frames: u64,
    pub in_bytes: u64,
    pub out_frames: u64,
    pub out_bytes: u64,
    last_in: Option<(usize, Instant)>,
}

impl LinkStats {
    pub fn received_frame(&mut self, size: usize) {
        self.in_frames = self.in_frames.saturating_add(1);
        self.last_in = Some((size, Instant::now()));
    }
}

impl fmt::Display for LinkStats {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Self {
            in_frames,
            in_bytes,
            out_frames,
            out_bytes,
            last_in,
        } = self;
        let (size, age) = last_in.map_or((0, 0), |(size, at)| (size, at.elapsed().as_millis()));
        write!(
            f,
            "quick share: l2cap link stats in {in_frames} frames {in_bytes} bytes, out {out_frames} frames {out_bytes} bytes, last in {size} bytes {age} ms ago"
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reasons_use_fixed_labels() {
        use Reason::*;
        for (reason, label) in [
            (PeerEof, "peer-eof"),
            (PeerDisconnect, "peer-disconnect"),
            (ReadError, "read-error"),
            (WriteError, "write-error"),
            (OversizedFrame(Direction::In), "oversized-frame"),
            (BadFrame("session"), "bad-frame"),
            (CocFrame(coc::DecodeError::Command), "bad-frame"),
            (TruncatedSdu, "truncated-sdu"),
            (SetupError, "setup-error"),
            (SetupTimeout, "setup-timeout"),
            (FlushTimeout, "flush-timeout"),
            (WriteTimeout, "write-timeout"),
            (ReadIdle, "read-idle"),
            (SessionError("upgrade-barrier-timeout"), "session-error"),
            (SessionEnded, "session-ended"),
            (Cancelled, "cancelled"),
        ] {
            assert_eq!(reason.label(), label);
        }
        assert_eq!(Reason::read(&io::ErrorKind::UnexpectedEof.into()), PeerEof);
        assert_eq!(
            Reason::read(&io::ErrorKind::ConnectionReset.into()),
            ReadError
        );
        assert_eq!(
            Reason::frame(framing::OVERSIZED, "session-offline").to_string(),
            "oversized-frame in"
        );
        assert_eq!(
            Reason::frame(framing::EMPTY, "session-offline").to_string(),
            "bad-frame: session-offline"
        );
        assert_eq!(
            Reason::outgoing(&io::Error::new(
                io::ErrorKind::InvalidData,
                framing::OVERSIZED
            ))
            .to_string(),
            "oversized-frame out"
        );
        assert_eq!(
            Reason::outgoing(&io::ErrorKind::InvalidData.into()).to_string(),
            "bad-frame: outgoing"
        );
        assert_eq!(
            Reason::session(&framing::OVERSIZED),
            OversizedFrame(Direction::In)
        );
        assert_eq!(
            Reason::session(outgoing_frame_error(framing::OVERSIZED).as_ref()),
            OversizedFrame(Direction::Out)
        );
        assert_eq!(
            Reason::session(&framing::EMPTY).to_string(),
            "bad-frame: session"
        );
        assert_eq!(Reason::session(&qs::Error("read-idle")), ReadIdle);
        assert_eq!(
            Reason::session(&qs::Error("upgrade-barrier-timeout")).to_string(),
            "session-error: upgrade-barrier-timeout"
        );
        assert_eq!(
            Reason::session(&io::Error::other("untrusted data")).to_string(),
            "session-error: io"
        );
        assert_eq!(
            Reason::session(&qs::Error("handshake-timeout")),
            SetupTimeout
        );
    }

    #[test]
    fn first_cause_survives_teardown() {
        let cause = Cause::default();
        assert_eq!(cause.reason(), Reason::Cancelled);
        cause.clone().record(Reason::BadFrame("session"));
        cause.record(Reason::WriteError);
        assert_eq!(cause.reason(), Reason::BadFrame("session"));
    }

    #[tokio::test(start_paused = true)]
    async fn l2cap_stats_line_format() {
        let mut stats = LinkStats::default();
        assert_eq!(
            stats.to_string(),
            "quick share: l2cap link stats in 0 frames 0 bytes, out 0 frames 0 bytes, last in 0 bytes 0 ms ago"
        );
        stats.received_frame(27);
        stats.received_frame(135);
        stats.in_bytes = 170;
        stats.out_frames = 1;
        stats.out_bytes = 5;
        tokio::time::advance(std::time::Duration::from_millis(29)).await;
        assert_eq!(
            stats.to_string(),
            "quick share: l2cap link stats in 2 frames 170 bytes, out 1 frames 5 bytes, last in 135 bytes 29 ms ago"
        );
    }
}
