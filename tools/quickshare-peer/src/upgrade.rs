//! Scripted BWU host and client. Ordinary mode uses the independent rqs_lib peer.
use andromeda_connect_quickshare::{
    self as qs, bwu,
    crypto::{Channel, ClientHandshake, ServerHandshake},
    endpoint::Endpoint,
    payload::Assembler,
    proto::{location_nearby_connections as n, sharing_nearby as s},
    wire,
};
use n::bandwidth_upgrade_negotiation_frame::{
    upgrade_path_info::{Medium, WifiDirectCredentials, WifiHotspotCredentials, WifiLanSocket},
    EventType, UpgradePathInfo,
};
use prost::Message;
use std::{
    fs::File,
    io::{Seek, SeekFrom, Write},
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::PathBuf,
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpListener, TcpSocket, TcpStream},
    time::{self, Instant},
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
#[derive(Clone, Copy)]
struct Destination {
    listen: IpAddr,
    offered: IpAddr,
    port: Option<u16>,
    frequency: Option<i32>,
}

struct Peer<S = TcpStream> {
    socket: S,
    channel: Option<Channel>,
    assembler: Assembler,
    decoder: qs::framing::Decoder,
    pending: Vec<u8>,
}
impl<S: AsyncRead + AsyncWrite + Unpin> Peer<S> {
    fn new(socket: S) -> Self {
        Self {
            socket,
            channel: None,
            assembler: Assembler::default(),
            decoder: qs::framing::Decoder::default(),
            pending: Vec::new(),
        }
    }
    async fn raw(&mut self) -> Result<Vec<u8>> {
        // Keep partial framing when accept wins a select while draining the
        // old transport. read() is cancellation-safe; read_exact() is not.
        loop {
            let (used, frame) = self
                .decoder
                .consume_limited(&self.pending, qs::framing::MAX_FRAME)?;
            self.pending.drain(..used);
            if let Some(frame) = frame {
                return Ok(frame);
            }
            let mut bytes = [0; 16 * 1024];
            let count = self.socket.read(&mut bytes).await?;
            if count == 0 {
                return Err("connection closed".into());
            }
            self.pending.extend_from_slice(&bytes[..count]);
        }
    }
    async fn write_raw(&mut self, bytes: &[u8]) -> Result<()> {
        self.socket.write_all(&qs::framing::encode(bytes)?).await?;
        Ok(())
    }
    async fn send(&mut self, frame: &n::OfflineFrame) -> Result<()> {
        let bytes = frame.encode_to_vec();
        let bytes = if let Some(channel) = &mut self.channel {
            channel.encrypt(&bytes)?
        } else {
            bytes
        };
        self.write_raw(&bytes).await
    }
    async fn offline(&mut self) -> Result<n::V1Frame> {
        let bytes = self.raw().await?;
        let bytes = match &mut self.channel {
            Some(channel) => channel.decrypt(&bytes)?,
            None => bytes,
        };
        Ok(wire::parse_offline(&bytes)?)
    }
    async fn next(&mut self) -> Result<n::V1Frame> {
        loop {
            let frame = self.offline().await?;
            if frame.r#type == Some(n::v1_frame::FrameType::KeepAlive.into()) {
                if !frame.keep_alive.ok_or("missing keepalive")?.ack() {
                    self.send(&wire::keepalive(true)).await?;
                }
            } else {
                return Ok(frame);
            }
        }
    }
    async fn sharing(&mut self, frame: &s::Frame) -> Result<()> {
        for frame in wire::bytes_frames(frame)? {
            self.send(&frame).await?;
        }
        Ok(())
    }
    async fn read_sharing(&mut self) -> Result<s::V1Frame> {
        loop {
            let frame = self.next().await?;
            let payload = frame.payload_transfer.ok_or("expected sharing payload")?;
            if let Some(bytes) = self.assembler.push(
                &payload.payload_header.ok_or("header")?,
                &payload.payload_chunk.ok_or("chunk")?,
            )? {
                return Ok(wire::parse_sharing(&bytes)?);
            }
        }
    }
    async fn closed_after_cancel(&mut self) -> Result<()> {
        let bytes = match self.raw().await {
            Ok(bytes) => bytes,
            Err(_) => return Ok(()),
        };
        // EndpointManager sends a final DISCONNECTION on local cancellation.
        // Read the final frame in the socket's current mode.
        let bytes = match &mut self.channel {
            Some(channel) => channel.decrypt(&bytes)?,
            None => bytes,
        };
        let frame = wire::parse_offline(&bytes)?;
        if frame.r#type != Some(n::v1_frame::FrameType::Disconnection.into())
            || frame.disconnection.is_none()
        {
            return Err("unexpected frame before cancel close".into());
        }
        if self.raw().await.is_ok() {
            return Err("extra frame after cancel disconnection".into());
        }
        Ok(())
    }
}
fn option(args: &[String], key: &str) -> Option<String> {
    super::arg(args, key)
}
fn event(frame: &n::V1Frame) -> Option<i32> {
    frame
        .bandwidth_upgrade_negotiation
        .as_ref()
        .and_then(|v| v.event_type)
}
fn offered_before_consent(case: &str) -> bool {
    matches!(case, "consent-accept" | "consent-decline")
}
async fn wait_for_consent(peer: &mut Peer, listener: &TcpListener, decline: bool) -> Result<()> {
    peer.send(&wire::keepalive(false)).await?;
    let ack = async {
        loop {
            // The ACK proves the daemon processed the previous upgrade offer.
            let keepalive = peer
                .offline()
                .await?
                .keep_alive
                .ok_or("reply before consent")?;
            if keepalive.ack() {
                return Ok::<_, Box<dyn std::error::Error + Send + Sync>>(());
            }
            peer.send(&wire::keepalive(true)).await?;
        }
    };
    tokio::select! {
        biased;
        accepted = listener.accept() => { accepted?; return Err("upgrade dial before consent".into()); }
        result = ack => result?,
    }
    if tokio::time::timeout(Duration::from_millis(200), listener.accept())
        .await
        .is_ok()
    {
        return Err("upgrade dial before consent".into());
    }
    println!("BWU DEFERRED");
    use s::connection_response_frame::Status;
    let expected = if decline {
        Status::Reject
    } else {
        Status::Accept
    };
    if peer
        .read_sharing()
        .await?
        .connection_response
        .and_then(|r| r.status)
        != Some(expected.into())
    {
        return Err("unexpected sharing response".into());
    }
    if decline {
        tokio::select! {
            biased;
            accepted = listener.accept() => { accepted?; return Err("upgrade dial after decline".into()); }
            result = peer.closed_after_cancel() => result?,
        }
        println!("BWU DECLINED");
    }
    Ok(())
}
fn chunk(id: i64, total: usize, offset: usize, bytes: &[u8], last: bool) -> n::OfflineFrame {
    wire::offline(n::V1Frame {
        r#type: Some(n::v1_frame::FrameType::PayloadTransfer.into()),
        payload_transfer: Some(n::PayloadTransferFrame {
            packet_type: Some(n::payload_transfer_frame::PacketType::Data.into()),
            payload_header: Some(n::payload_transfer_frame::PayloadHeader {
                id: Some(id),
                r#type: Some(n::payload_transfer_frame::payload_header::PayloadType::File.into()),
                total_size: Some(total as i64),
                ..Default::default()
            }),
            payload_chunk: Some(n::payload_transfer_frame::PayloadChunk {
                offset: Some(offset as i64),
                flags: Some(i32::from(last)),
                body: Some(bytes.to_vec()),
            }),
            ..Default::default()
        }),
        ..Default::default()
    })
}
#[derive(Default)]
struct Received {
    bytes: Vec<u8>,
    file: Option<File>,
    len: usize,
}

fn receive_chunk(frame: n::V1Frame, received: &mut Received, id: i64, total: usize) -> Result<bool> {
    let payload = frame.payload_transfer.ok_or("expected file")?;
    let header = payload.payload_header.ok_or("header")?;
    let chunk = payload.payload_chunk.ok_or("chunk")?;
    if header.id != Some(id)
        || header.total_size != Some(total as i64)
        || chunk.offset != Some(received.len as i64)
    {
        return Err("payload continuity".into());
    }
    let end = received.len.checked_add(chunk.body().len()).ok_or("file overflow")?;
    if end > total {
        return Err("file overflow".into());
    }
    let last = chunk.flags() & 1 != 0;
    if last && end != total {
        return Err("short file".into());
    }
    if let Some(file) = &mut received.file {
        // Preserve holes in the throughput fixture so it doesn't write a GiB of zeros.
        if chunk.body().iter().all(|&byte| byte == 0) {
            file.seek(SeekFrom::Start(end as u64))?;
        } else {
            file.write_all(chunk.body())?;
        }
        if last {
            file.set_len(end as u64)?;
        }
    } else {
        received.bytes.extend_from_slice(chunk.body());
    }
    received.len = end;
    Ok(last)
}

async fn host(
    peer: &mut Peer,
    case: &str,
    destination: Destination,
    expected_id: Option<&str>,
    received: &mut Received,
    file: Option<(i64, usize)>,
    during: Option<n::OfflineFrame>,
) -> Result<bool> {
    let listener = TcpListener::bind(SocketAddr::new(destination.listen, 0)).await?;
    let direct_password = case.starts_with("direct-password");
    let direct_receiver = direct_password && file.is_some();
    let plaintext = case.starts_with("direct-password-plaintext");
    let port = destination.port.unwrap_or(listener.local_addr()?.port());
    let raw_ip = match destination.offered {
        IpAddr::V4(ip) => ip.octets().to_vec(),
        IpAddr::V6(ip) => ip.octets().to_vec(),
    };
    let ack = case != "no-ack";
    let path = UpgradePathInfo {
        medium: Some(
            match case {
                "direct" => Medium::WifiDirect,
                _ if direct_password => Medium::WifiDirect,
                "hotspot" => Medium::WifiHotspot,
                _ => Medium::WifiLan,
            }
            .into(),
        ),
        wifi_lan_socket: (!direct_password).then(|| WifiLanSocket {
            ip_address: Some(raw_ip.clone()),
            wifi_port: Some(port as i32),
            address_candidates: vec![n::ServiceAddress {
                ip_address: Some(raw_ip),
                port: Some(port as i32),
            }],
        }),
        wifi_direct_credentials: match case {
            "direct" => Some(WifiDirectCredentials {
                ssid: Some("BWU-PRIVATE-SSID".into()),
                password: Some("BWU-PRIVATE-PASSWORD".into()),
                gateway: Some("BWU-PRIVATE-GATEWAY".into()),
                ..Default::default()
            }),
            _ if direct_password => Some(WifiDirectCredentials {
                ssid: Some(
                    if case == "direct-password-bad-ssid" {
                        "BWU-PRIVATE-SSID"
                    } else {
                        "DIRECT-BWU-PRIVATE-SSID"
                    }
                    .into(),
                ),
                password: Some("BWU-PRIVATE-PASSWORD".into()),
                gateway: Some(destination.offered.to_string()),
                port: Some(port.into()),
                frequency: Some(match case {
                    "direct-password-unknown-channel" => 5170,
                    "direct-password-dfs-channel" => 5260,
                    _ => destination.frequency.unwrap_or(5180),
                }),
                ..Default::default()
            }),
            _ => None,
        },
        wifi_hotspot_credentials: (case == "hotspot").then(|| WifiHotspotCredentials {
            ssid: Some("BWU-PRIVATE-SSID".into()),
            password: Some("BWU-PRIVATE-PASSWORD".into()),
            gateway: Some("BWU-PRIVATE-GATEWAY".into()),
            ..Default::default()
        }),
        supports_client_introduction_ack: Some(ack),
        supports_disabling_encryption: plaintext.then_some(true),
        ..Default::default()
    };
    if case == "unreachable" {
        drop(listener);
        return refuse(peer, path, received, file).await;
    }
    if matches!(case, "direct" | "hotspot") {
        return refuse(peer, path, received, file).await;
    }
    if case == "direct-password-refused" {
        refuse(peer, path.clone(), received, file).await?;
        return refuse(peer, path, received, file).await;
    }
    if matches!(
        case,
        "direct-password-unknown-channel"
            | "direct-password-dfs-channel"
            | "direct-password-bad-ssid"
    ) {
        return refuse(peer, path, received, file).await;
    }
    if matches!(case, "local" | "third-party" | "off-subnet") {
        let result = refuse(peer, path, received, file).await?;
        if tokio::time::timeout(Duration::from_millis(20), listener.accept())
            .await
            .is_ok()
        {
            return Err("forbidden candidate was dialed".into());
        }
        return Ok(result);
    }
    peer.send(&bwu::negotiation(
        EventType::UpgradePathAvailable,
        Some(path.clone()),
    ))
    .await?;
    if offered_before_consent(case) {
        let decline = case == "consent-decline";
        wait_for_consent(peer, &listener, decline).await?;
        if decline {
            return Ok(false);
        }
    }
    if case == "direct-password-cancel" {
        println!("BWU CANCEL_READY");
        tokio::time::timeout(Duration::from_secs(5), peer.closed_after_cancel()).await??;
        println!("BWU CANCELED");
        return Ok(false);
    }
    if let Some(frame) = during {
        peer.send(&frame).await?;
    }
    if case == "early" {
        peer.send(&bwu::last_write()).await?;
    }
    // Drain old payloads concurrently with accept/introduction (a sender can
    // already be blocked writing its next file chunk when it receives the offer).
    let accept = listener.accept();
    tokio::pin!(accept);
    let socket = loop {
        tokio::select! {
            accepted = &mut accept => break accepted?.0,
            frame = peer.next() => { let (id, total) = file.ok_or("unexpected old payload")?; receive_chunk(frame?, received, id, total)?; },
        }
    };
    let mut new = Peer::new(socket);
    let intro = wire::parse_offline(&new.raw().await?)?;
    if event(&intro) != Some(EventType::ClientIntroduction.into()) {
        return Err("expected introduction".into());
    }
    let intro = intro
        .bandwidth_upgrade_negotiation
        .unwrap()
        .client_introduction
        .ok_or("missing introduction")?;
    if intro.endpoint_id != intro.last_endpoint_id
        || intro.supports_disabling_encryption != Some(plaintext)
        || intro.endpoint_id.as_ref().is_none_or(|id| id.len() != 4)
        || expected_id.is_some_and(|id| intro.endpoint_id.as_deref() != Some(id))
    {
        return Err("introduction identity".into());
    }
    println!("BWU INTRODUCTION");
    if case == "direct-password-kill" {
        println!("BWU CANCEL_READY");
        // The Direct TCP socket belongs to connectd. BlueZ still owns its RFCOMM fd.
        require_tcp_eof(&mut new.socket).await?;
        println!("BWU CANCELED");
        return Ok(false);
    }
    if case == "direct-password-change-before" {
        println!("BWU WAIT_LEASE_CHANGE");
        expect_refusal(peer, path, received, file).await?;
        if !matches!(
            time::timeout(Duration::from_secs(3), new.raw()).await,
            Ok(Err(_))
        ) {
            return Err("Direct socket survived lease change".into());
        }
        return Ok(true);
    }
    if case == "cancel-prepare" {
        return canceled(peer, &mut new).await;
    }
    if case == "second" {
        peer.send(&bwu::negotiation(
            EventType::UpgradePathAvailable,
            Some(path.clone()),
        ))
        .await?;
        loop {
            let frame = peer.next().await?;
            if event(&frame) == Some(EventType::UpgradeFailure.into()) {
                if frame
                    .bandwidth_upgrade_negotiation
                    .unwrap()
                    .upgrade_path_info
                    != Some(path.clone())
                {
                    return Err("failure echo".into());
                }
                println!("BWU SECOND_REFUSED");
                break;
            }
            let (id, total) = file.ok_or("unexpected old payload")?;
            receive_chunk(frame, received, id, total)?;
        }
    }
    if ack {
        new.send(&bwu::negotiation(EventType::ClientIntroductionAck, None))
            .await?;
    }
    if direct_receiver {
        peer.send(&bwu::last_write()).await?;
    }
    loop {
        let frame = peer.next().await?;
        if event(&frame) == Some(EventType::LastWriteToPriorChannel.into()) {
            break;
        }
        let (id, total) = file.ok_or("unexpected old payload")?;
        receive_chunk(frame, received, id, total)?;
    }
    if case != "early" && !direct_receiver {
        peer.send(&bwu::last_write()).await?;
    }
    if case == "second-after-last" {
        peer.send(&bwu::negotiation(
            EventType::UpgradePathAvailable,
            Some(path.clone()),
        ))
        .await?;
    }
    let safe = peer.next().await?;
    if event(&safe) != Some(EventType::SafeToClosePriorChannel.into()) {
        return Err("expected safe-to-close".into());
    }
    if case == "cancel-drain" {
        return canceled(peer, &mut new).await;
    }
    if case == "no-safe" {
        // Daemon's ten-second watchdog must close both sockets, never resume old traffic.
        let start = tokio::time::Instant::now();
        if peer.raw().await.is_ok() {
            return Err("traffic after missing safe-to-close".into());
        }
        if start.elapsed() > Duration::from_secs(13) {
            return Err("unbounded drain".into());
        }
        if !matches!(
            tokio::time::timeout(Duration::from_secs(2), new.raw()).await,
            Ok(Err(_))
        ) {
            return Err("replacement survived failed drain".into());
        }
        println!("BWU BOUNDED_ERROR");
        return Ok(false);
    }
    peer.send(&bwu::safe_to_close()).await?;
    let disconnection = wire::parse_offline(&peer.raw().await?)?;
    if disconnection.disconnection != bwu::disconnect().v1.unwrap().disconnection {
        return Err("plaintext disconnect".into());
    }
    peer.write_raw(&bwu::disconnect().encode_to_vec()).await?;
    let wrong_mode = if case.ends_with("-wrong-mode") {
        let frame = wire::keepalive(false).encode_to_vec();
        Some(if plaintext {
            peer.channel
                .as_mut()
                .ok_or("missing encryption")?
                .encrypt(&frame)?
        } else {
            frame
        })
    } else {
        None
    };
    // Preserve the sequence counters if encryption continues on the new socket.
    std::mem::swap(&mut peer.socket, &mut new.socket);
    std::mem::swap(&mut peer.decoder, &mut new.decoder);
    std::mem::swap(&mut peer.pending, &mut new.pending);
    if plaintext {
        peer.channel = None;
    }
    drop(new);
    println!("BWU SWITCHED");
    if let Some(bytes) = wrong_mode {
        peer.write_raw(&bytes).await?;
        require_tcp_eof(&mut peer.socket).await?;
        println!("BWU WRONG_MODE_REJECTED");
        return Ok(false);
    }
    if case == "direct-password-change-after" {
        // A keepalive round trip proves the daemon installed the replacement.
        peer.send(&wire::keepalive(false)).await?;
        let keepalive = time::timeout(Duration::from_secs(3), peer.offline())
            .await??
            .keep_alive
            .ok_or("expected keepalive on the Direct socket")?;
        if !keepalive.ack() {
            return Err("expected keepalive ACK on the Direct socket".into());
        }
        println!("BWU WAIT_LEASE_CHANGE");
        if !matches!(
            time::timeout(Duration::from_secs(5), peer.next()).await,
            Ok(Err(_))
        ) {
            return Err("switched transfer survived lease change".into());
        }
        println!("BWU LEASE_LOST");
        return Ok(false);
    }
    if case == "second-after-last" {
        let refusal = peer.next().await?;
        if event(&refusal) != Some(EventType::UpgradeFailure.into())
            || refusal
                .bandwidth_upgrade_negotiation
                .unwrap()
                .upgrade_path_info
                != Some(path)
        {
            return Err("missing deferred refusal".into());
        }
        println!("BWU SECOND_REFUSED");
    }
    Ok(true)
}
async fn canceled(peer: &mut Peer, new: &mut Peer) -> Result<bool> {
    println!("BWU CANCEL_READY");
    // A polite frame does not renew the deadline; neither socket may survive it.
    match tokio::time::timeout(Duration::from_secs(2), async {
        tokio::try_join!(peer.closed_after_cancel(), new.closed_after_cancel())
    })
    .await
    {
        Ok(result) => {
            result?;
        }
        Err(_) => return Err("cancel did not drop both transports promptly".into()),
    }
    println!("BWU CANCELED");
    Ok(false)
}
async fn refuse(
    peer: &mut Peer,
    path: UpgradePathInfo,
    received: &mut Received,
    file: Option<(i64, usize)>,
) -> Result<bool> {
    peer.send(&bwu::negotiation(
        EventType::UpgradePathAvailable,
        Some(path.clone()),
    ))
    .await?;
    expect_refusal(peer, path, received, file).await
}

async fn expect_refusal(
    peer: &mut Peer,
    expected: UpgradePathInfo,
    received: &mut Received,
    file: Option<(i64, usize)>,
) -> Result<bool> {
    loop {
        let frame = peer.next().await?;
        if event(&frame) == Some(EventType::UpgradeFailure.into()) {
            if frame
                .bandwidth_upgrade_negotiation
                .unwrap()
                .upgrade_path_info
                != Some(expected)
            {
                return Err("failure echo".into());
            }
            println!("BWU REFUSED");
            return Ok(true);
        }
        let (id, total) = file.ok_or("unexpected old payload")?;
        receive_chunk(frame, received, id, total)?;
    }
}

async fn read_proposal(peer: &mut Peer) -> Result<UpgradePathInfo> {
    let frame = peer.next().await?;
    if event(&frame) != Some(EventType::UpgradePathAvailable.into()) {
        return Err("expected daemon upgrade offer".into());
    }
    frame
        .bandwidth_upgrade_negotiation
        .unwrap()
        .upgrade_path_info
        .ok_or_else(|| "missing upgrade path".into())
}

async fn read_daemon_offer(peer: &mut Peer) -> Result<(UpgradePathInfo, SocketAddr)> {
    let path = read_proposal(peer).await?;
    let lan = path.wifi_lan_socket.as_ref().ok_or("LAN credentials")?;
    let offer = bwu::LanOffer::parse(&path)?;
    if !offer.ack
        || path.supports_disabling_encryption != Some(false)
        || offer.candidates.len() != lan.address_candidates.len()
        || offer.candidates.len() > 4
        || !offer.candidates.iter().all(SocketAddr::is_ipv4)
        || lan
            .address_candidates
            .last()
            .is_none_or(|last| last.ip_address != lan.ip_address || last.port != lan.wifi_port)
    {
        return Err("invalid daemon LAN offer".into());
    }
    // The fixture's fake NetworkManager labels the bwu0 veth as the participant's LAN.
    let address = offer
        .candidates
        .into_iter()
        .find(|addr| addr.ip() == IpAddr::from([10, 99, 1, 1]))
        .ok_or("missing fixture LAN address")?;
    Ok((path, address))
}

async fn require_closed_socket(peer: &mut Peer, timeout: Duration) -> Result<()> {
    if !matches!(time::timeout(timeout, peer.raw()).await, Ok(Err(_))) {
        return Err("upgrade socket did not close".into());
    }
    Ok(())
}

async fn require_tcp_eof(socket: &mut TcpStream) -> Result<()> {
    let mut byte = [0];
    match time::timeout(Duration::from_secs(3), socket.read(&mut byte)).await? {
        Ok(0) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::ConnectionReset => Ok(()),
        Err(err) => Err(err.into()),
        Ok(_) => Err("expected upgrade TCP socket to close".into()),
    }
}

async fn require_closed_listener(address: SocketAddr) -> Result<()> {
    if !matches!(time::timeout(Duration::from_secs(2), TcpStream::connect(address)).await,
        Ok(Err(error)) if error.kind() == std::io::ErrorKind::ConnectionRefused)
    {
        return Err("upgrade listener still open".into());
    }
    Ok(())
}

async fn try_bad_introductions(peer: &mut Peer, address: SocketAddr) -> Result<()> {
    let crossing = bwu::lan_path(&["10.99.1.2:54321".parse()?]).unwrap();
    peer.send(&bwu::negotiation(
        EventType::UpgradePathAvailable,
        Some(crossing.clone()),
    ))
    .await?;
    let refused = peer
        .next()
        .await?
        .bandwidth_upgrade_negotiation
        .ok_or("crossing reply")?;
    if refused.event_type != Some(EventType::UpgradeFailure.into())
        || refused.upgrade_path_info != Some(crossing)
    {
        return Err("crossing offer was not refused".into());
    }
    println!("BWU CROSSING_REFUSED");

    let socket = TcpSocket::new_v4()?;
    socket.bind("10.99.3.2:0".parse()?)?;
    let mut outside = Peer::new(socket.connect(address).await?);
    let _ = outside.send(&bwu::introduction(*b"Phon")?).await;
    require_closed_socket(&mut outside, Duration::from_secs(2)).await?;

    for bytes in [bwu::introduction(*b"Rand")?.encode_to_vec(), vec![0xff]] {
        let mut bad = Peer::new(TcpStream::connect(address).await?);
        bad.write_raw(&bytes).await?;
        require_closed_socket(&mut bad, Duration::from_secs(2)).await?;
    }
    println!("BWU BAD_INTRODUCTIONS_CLOSED");
    Ok(())
}

async fn client_consent(peer: &mut Peer, declined: bool) -> Result<()> {
    if time::timeout(Duration::from_millis(200), peer.next())
        .await
        .is_ok()
    {
        return Err("upgrade offer before consent".into());
    }
    println!("BWU CONSENT_READY");
    use s::connection_response_frame::Status;
    let status = if declined {
        Status::Reject
    } else {
        Status::Accept
    };
    if peer
        .read_sharing()
        .await?
        .connection_response
        .and_then(|r| r.status)
        != Some(status.into())
    {
        return Err("unexpected sharing response".into());
    }
    if declined {
        peer.closed_after_cancel().await?;
        println!("BWU DECLINED");
    }
    Ok(())
}

async fn send_as_upgrade_client(peer: &mut Peer, case: &str, bytes: &[u8]) -> Result<()> {
    let declined = case == "client-decline";
    client_consent(peer, declined).await?;
    if declined {
        return Ok(());
    }

    let first = bytes.len().min(64 * 1024);
    peer.send(&chunk(42, bytes.len(), 0, &bytes[..first], false))
        .await?;
    let (path, mut address) = read_daemon_offer(peer).await?;
    let offered_at = Instant::now();
    match case {
        "client-retry" => {
            let mut pending = Peer::new(TcpStream::connect(address).await?);
            peer.send(&bwu::negotiation(EventType::UpgradeFailure, Some(path)))
                .await?;
            require_closed_socket(&mut pending, Duration::from_secs(2)).await?;
            require_closed_listener(address).await?;
            println!("BWU FIRST_REFUSED");
            (_, address) =
                time::timeout(Duration::from_secs(13), read_daemon_offer(peer)).await??;
            if offered_at.elapsed() < Duration::from_secs(10) {
                return Err("LAN retry was early".into());
            }
        }
        "client-timeout" => {
            let mut silent = Peer::new(TcpStream::connect(address).await?);
            silent.socket.write_all(&[0, 0]).await?;
            require_closed_socket(&mut silent, Duration::from_secs(7)).await?;
            time::sleep_until(offered_at + Duration::from_millis(15_500)).await;
            require_closed_listener(address).await?;
            println!("BWU TIMED_OUT");
        }
        "client-cancel" => {
            let mut pending = Peer::new(TcpStream::connect(address).await?);
            canceled(peer, &mut pending).await?;
            require_closed_listener(address).await?;
            return Ok(());
        }
        "client-in-flight" => try_bad_introductions(peer, address).await?,
        _ => return Err("unknown upgrade client case".into()),
    }

    let offset = if case == "client-timeout" {
        first
    } else {
        switch_client(peer, address, bytes, first).await?
    };
    finish_client(peer, bytes, offset).await
}

async fn switch_client(
    peer: &mut Peer,
    address: SocketAddr,
    bytes: &[u8],
    first: usize,
) -> Result<usize> {
    let mut new = Peer::new(TcpStream::connect(address).await?);
    new.send(&bwu::introduction(*b"Phon")?).await?;
    bwu::parse_ack(&new.raw().await?)?;
    require_closed_listener(address).await?;
    let end = bytes.len().min(first * 2);
    peer.send(&chunk(42, bytes.len(), first, &bytes[first..end], false))
        .await?;
    peer.send(&bwu::last_write()).await?;
    if event(&peer.next().await?) != Some(EventType::LastWriteToPriorChannel.into()) {
        return Err("expected daemon LAST_WRITE".into());
    }
    peer.send(&bwu::safe_to_close()).await?;
    if event(&peer.next().await?) != Some(EventType::SafeToClosePriorChannel.into()) {
        return Err("expected daemon SAFE_TO_CLOSE".into());
    }
    let disconnection = wire::parse_offline(&peer.raw().await?)?;
    if disconnection.disconnection != bwu::disconnect().v1.unwrap().disconnection {
        return Err("plaintext disconnect".into());
    }
    peer.write_raw(&bwu::disconnect().encode_to_vec()).await?;
    new.channel = peer.channel.take();
    new.assembler = std::mem::take(&mut peer.assembler);
    *peer = new;
    println!("BWU SWITCHED");
    Ok(end)
}

async fn finish_client(peer: &mut Peer, bytes: &[u8], mut offset: usize) -> Result<()> {
    for part in bytes[offset..].chunks(64 * 1024) {
        peer.send(&chunk(42, bytes.len(), offset, part, false))
            .await?;
        offset += part.len();
    }
    peer.send(&chunk(42, bytes.len(), bytes.len(), &[], true))
        .await?;
    if peer.next().await?.disconnection.is_none() {
        return Err("completion".into());
    }
    println!("RESULT Finished");
    Ok(())
}

async fn hotspot_client(peer: &mut Peer, case: &str, bytes: &[u8]) -> Result<()> {
    client_consent(peer, false).await?;
    let first = 64 * 1024;
    peer.send(&chunk(42, bytes.len(), 0, &bytes[..first], false))
        .await?;
    if case == "hotspot-client-never" {
        if time::timeout(Duration::from_secs(3), peer.next())
            .await
            .is_ok()
        {
            return Err("unexpected upgrade with hotspot unavailable".into());
        }
        return finish_client(peer, bytes, first).await;
    }
    if case == "hotspot-client-lan-fallback" {
        let (lan, _) = read_daemon_offer(peer).await?;
        peer.send(&bwu::negotiation(EventType::UpgradeFailure, Some(lan)))
            .await?;
    }

    let path = read_proposal(peer).await?;
    let ap = path
        .wifi_hotspot_credentials
        .as_ref()
        .ok_or("missing hotspot credentials")?;
    if path.medium != Some(Medium::WifiHotspot.into())
        || path.supports_client_introduction_ack != Some(true)
        || path.supports_disabling_encryption != Some(false)
        || ap.ssid().len() != 12
        || ap.password().len() != 20
        || !ap
            .ssid()
            .bytes()
            .chain(ap.password().bytes())
            .all(|b| b.is_ascii_alphanumeric())
        || ap.frequency() != 2437
    {
        return Err("invalid hotspot offer".into());
    }
    let gateway: Ipv4Addr = ap
        .gateway()
        .parse()
        .map_err(|_| "invalid hotspot gateway")?;
    let port = u16::try_from(ap.port()).map_err(|_| "invalid hotspot port")?;
    if gateway != Ipv4Addr::new(10, 99, 4, 1) || port == 0 {
        return Err("unexpected hotspot endpoint".into());
    }
    let address = SocketAddr::from((gateway, port));
    let offset = match case {
        "hotspot-client-success" | "hotspot-client-lan-fallback" => {
            switch_client(peer, address, bytes, first).await?
        }
        "hotspot-client-timeout" => {
            // Keep servicing the old link while leaving the AP without a client.
            if time::timeout(Duration::from_millis(30_500), peer.next())
                .await
                .is_ok()
            {
                return Err("unexpected frame while waiting for hotspot timeout".into());
            }
            println!("BWU TIMED_OUT");
            first
        }
        "hotspot-client-refused" => {
            peer.send(&bwu::negotiation(EventType::UpgradeFailure, Some(path)))
                .await?;
            first
        }
        "hotspot-client-wifi-picked" => {
            println!("BWU CANCEL_READY");
            if time::timeout(Duration::from_secs(1), peer.next())
                .await
                .is_ok()
            {
                return Err("unexpected frame after hotspot ended".into());
            }
            first
        }
        "hotspot-client-wifi-picked-switched" => {
            switch_client(peer, address, bytes, first).await?;
            println!("BWU CANCEL_READY");
            require_closed_socket(peer, Duration::from_secs(3)).await?;
            return Ok(());
        }
        "hotspot-client-wifi-picked-after-ack" => {
            let mut new = Peer::new(TcpStream::connect(address).await?);
            new.send(&bwu::introduction(*b"Phon")?).await?;
            bwu::parse_ack(&new.raw().await?)?;
            println!("BWU ACKED");
            // The fixture drops the AP before we send LAST_WRITE.
            require_tcp_eof(&mut new.socket).await?;
            return Ok(());
        }
        "hotspot-client-cancel" => {
            let _pending = TcpStream::connect(address).await?;
            println!("BWU CANCEL_READY");
            time::timeout(Duration::from_secs(2), peer.closed_after_cancel()).await??;
            println!("BWU CANCELED");
            return Ok(());
        }
        "hotspot-client-kill" => {
            let mut pending = TcpStream::connect(address).await?;
            println!("BWU CANCEL_READY");
            // BlueZ still owns its RFCOMM fd. The TCP socket belongs to connectd.
            require_tcp_eof(&mut pending).await?;
            println!("BWU CANCELED");
            return Ok(());
        }
        _ => return Err("unknown hotspot client case".into()),
    };
    finish_client(peer, bytes, offset).await
}

fn has_direct_channels(metadata: &n::MediumMetadata, frequency: Option<i32>) -> bool {
    let channel = frequency.as_ref().map(std::slice::from_ref);
    metadata.available_channels.as_ref().map(|list| list.channels.as_slice()) == channel
        && metadata.wifi_direct_cli_usable_channels.as_ref().map(|list| list.channels.as_slice())
            == channel
}

async fn read_direct_request(
    peer: &mut Peer,
    expected_frequency: Option<&str>,
) -> Result<UpgradePathInfo> {
    let frame = peer.next().await?;
    let path = frame
        .bandwidth_upgrade_negotiation
        .as_ref()
        .and_then(|negotiation| negotiation.upgrade_path_info.as_ref())
        .ok_or("missing Direct request path")?;
    let metadata = path
        .upgrade_path_request
        .as_ref()
        .and_then(|request| request.medium_meta_data.as_ref())
        .ok_or("missing Direct request metadata")?;
    metadata.supports_5_ghz.ok_or("missing 5 GHz capability")?;
    if let Some(expected) = expected_frequency {
        let expected = (expected != "none").then(|| expected.parse()).transpose()?;
        let channel = expected.filter(|frequency| (5000..5900).contains(frequency));
        if metadata.ap_frequency != expected || !has_direct_channels(metadata, channel)
            || (channel.is_some() && metadata.supports_5_ghz != Some(true))
        {
            return Err("incorrect Direct channel hints".into());
        }
    }
    if bwu::request_wifi_direct(n::MediumMetadata {
        supports_5_ghz: metadata.supports_5_ghz,
        ap_frequency: metadata.ap_frequency,
        available_channels: metadata.available_channels.clone(),
        wifi_direct_cli_usable_channels: metadata.wifi_direct_cli_usable_channels.clone(),
        ..Default::default()
    })
        .v1
        .as_ref()
        != Some(&frame)
    {
        return Err("unexpected Direct request".into());
    }
    println!("BWU DIRECT_REQUEST");
    Ok(path.clone())
}

pub async fn run(args: &[String]) -> Result<()> {
    let case = option(args, "--upgrade").ok_or("upgrade case")?;
    let client = case.starts_with("client-");
    let hotspot = case.starts_with("hotspot-client-");
    let direct_request = case.starts_with("direct-request");
    let no_direct_request = case == "direct-request-blocked";
    let bind = option(args, "--bind");
    let upgrade_ip = option(args, "--upgrade-ip");
    let ip: IpAddr = if direct_request || case.starts_with("direct-password") {
        upgrade_ip.or_else(|| bind.clone())
    } else {
        upgrade_ip
    }
    .unwrap_or_else(|| "10.99.0.1".into())
    .parse()?;
    let mut destination = Destination {
        listen: ip,
        offered: option(args, "--candidate-ip")
            .map(|ip| ip.parse())
            .transpose()?
            .unwrap_or(ip),
        port: option(args, "--candidate-port")
            .map(|port| port.parse())
            .transpose()?,
        frequency: None,
    };
    let sending = args.get(1).is_some_and(|v| v == "send");
    let endpoint = Endpoint {
        name: "BWU phone".into(),
        kind: 1,
    };
    let socket = if sending {
        TcpStream::connect(option(args, "--addr").ok_or("address")?).await?
    } else {
        let listener = TcpListener::bind((bind.as_deref().unwrap_or("127.0.0.1"), 0)).await?;
        println!("PORT {}", listener.local_addr()?.port());
        listener.accept().await?.0
    };
    let mut peer = Peer::new(socket);
    let (keys, expected_id) = if sending {
        let mut request = wire::connection_request(&endpoint, *b"Phon")?;
        let capabilities = request
            .v1
            .as_mut()
            .unwrap()
            .connection_request
            .as_mut()
            .unwrap();
        if client {
            capabilities.medium_metadata = Some(n::MediumMetadata {
                medium_role: Some(n::MediumRole {
                    support_wifi_direct_group_client: Some(true),
                    support_wifi_direct_group_owner: Some(false),
                }),
                ..Default::default()
            });
        } else if hotspot {
            capabilities.mediums = vec![n::connection_request_frame::Medium::WifiHotspot.into()];
            if case == "hotspot-client-lan-fallback" {
                capabilities
                    .mediums
                    .push(n::connection_request_frame::Medium::WifiLan.into());
            }
            if args.iter().any(|arg| arg == "--also-direct") {
                capabilities
                    .mediums
                    .push(n::connection_request_frame::Medium::WifiDirect.into());
                capabilities.medium_metadata = Some(n::MediumMetadata {
                    medium_role: Some(n::MediumRole {
                        support_wifi_direct_group_owner: Some(true),
                        ..Default::default()
                    }),
                    ..Default::default()
                });
            }
        } else if direct_request {
            capabilities.mediums = vec![
                n::connection_request_frame::Medium::WifiDirect.into(),
                n::connection_request_frame::Medium::Bluetooth.into(),
            ];
            capabilities.medium_metadata = Some(n::MediumMetadata {
                medium_role: Some(n::MediumRole {
                    support_wifi_direct_group_owner: Some(true),
                    support_wifi_direct_group_client: Some(true),
                }),
                ..Default::default()
            });
        } else {
            // Responder cases isolate the peer's offer from a competing local one.
            capabilities.mediums.clear();
        }
        peer.send(&request).await?;
        let (client, init) = ClientHandshake::start()?;
        peer.write_raw(&init).await?;
        let (keys, finish) = client.finish(&peer.raw().await?)?;
        peer.write_raw(&finish).await?;
        peer.send(&wire::connection_response()).await?;
        let response = wire::parse_offline(&peer.raw().await?)?;
        if response.connection_response.is_none() {
            return Err("connection response".into());
        }
        (keys, option(args, "--expected-id"))
    } else {
        let request = wire::parse_offline(&peer.raw().await?)?
            .connection_request
            .ok_or("request")?;
        if let Some(expect) = option(args, "--expect-direct") {
            let metadata = request.medium_metadata.as_ref();
            let frequency = option(args, "--expected-ap-frequency")
                .map(|value| value.parse::<i32>())
                .transpose()?;
            let valid = match expect.as_str() {
                "off" => request.mediums == [5] && metadata.is_none(),
                "password" => {
                    request.mediums == [5, 8]
                        && metadata.is_some_and(|metadata| {
                            metadata.supported_wifi_direct_auth_types == [1]
                                && metadata.supports_5_ghz == frequency.map(|_| true)
                                && metadata.ap_frequency == frequency
                                && has_direct_channels(metadata, frequency)
                                && metadata.bssid.is_none()
                                && metadata.ip_address.is_none()
                                && metadata.medium_role.as_ref().is_some_and(|role| {
                                    role.support_wifi_direct_group_client == Some(true)
                                        && role.support_wifi_direct_group_owner == Some(false)
                                })
                        })
                }
                _ => false,
            };
            if !valid {
                return Err("unexpected Wi-Fi Direct advertisement".into());
            }
            println!("DIRECT_ADVERTISED {expect}");
            if let Some(metadata) = metadata.filter(|_| frequency.is_some()) {
                println!(
                    "DIRECT_CHANNELS supports_5_ghz={} ap_frequency={} available_channels={:?} wifi_direct_cli_usable_channels={:?}",
                    metadata.supports_5_ghz(), metadata.ap_frequency(),
                    metadata.available_channels.as_ref().unwrap().channels,
                    metadata.wifi_direct_cli_usable_channels.as_ref().unwrap().channels
                );
                destination.frequency = metadata.ap_frequency;
            }
        }
        let expected_id = request.endpoint_id;
        let (server, response) = ServerHandshake::start(&peer.raw().await?)?;
        peer.write_raw(&response).await?;
        let keys = server.finish(&peer.raw().await?)?;
        wire::parse_offline(&peer.raw().await?)?
            .connection_response
            .ok_or("response")?;
        peer.send(&wire::connection_response()).await?;
        (keys, expected_id)
    };
    let pin = keys.pin.clone();
    println!("PIN {pin}");
    peer.channel = Some(keys.channel(!sending));
    peer.sharing(&wire::paired_key()?).await?;
    peer.read_sharing().await?;
    peer.sharing(&wire::paired_result()).await?;
    peer.read_sharing().await?;
    if sending {
        let file = PathBuf::from(option(args, "--file").ok_or("file")?);
        let bytes = std::fs::read(&file)?;
        let intro = s::IntroductionFrame {
            file_metadata: vec![s::FileMetadata {
                name: Some(file.file_name().ok_or("basename")?.to_string_lossy().into()),
                size: Some(bytes.len() as i64),
                payload_id: Some(42),
                ..Default::default()
            }],
            ..Default::default()
        };
        peer.sharing(&wire::sharing(s::V1Frame {
            r#type: Some(s::v1_frame::FrameType::Introduction.into()),
            introduction: Some(intro),
            ..Default::default()
        }))
        .await?;
        if client {
            return send_as_upgrade_client(&mut peer, &case, &bytes).await;
        }
        if hotspot {
            return hotspot_client(&mut peer, &case, &bytes).await;
        }
        if !offered_before_consent(&case)
            && peer
                .read_sharing()
                .await?
                .connection_response
                .and_then(|r| r.status)
                != Some(s::connection_response_frame::Status::Accept.into())
        {
            return Err("declined".into());
        }
        let request_path = if direct_request && !no_direct_request {
            let frequency = option(args, "--expected-ap-frequency");
            Some(read_direct_request(&mut peer, frequency.as_deref()).await?)
        } else {
            None
        };
        let split = if matches!(case.as_str(), "in-flight" | "direct-request-silent") {
            bytes.len().min(64 * 1024)
        } else {
            0
        };
        if split != 0 {
            peer.send(&chunk(42, bytes.len(), 0, &bytes[..split], false))
                .await?;
        }
        let end = if case == "in-flight" {
            bytes.len().min(split * 2)
        } else {
            split
        };
        let during =
            (end > split).then(|| chunk(42, bytes.len(), split, &bytes[split..end], false));
        match case.as_str() {
            "direct-request-blocked" => {
                // Give a request time to arrive before sending the payload.
                if time::timeout(Duration::from_secs(3), peer.next())
                    .await
                    .is_ok()
                {
                    return Err("unexpected frame while Wi-Fi Direct request is blocked".into());
                }
                println!("BWU NO_DIRECT_REQUEST");
            }
            "direct-request-refused" => {
                peer.send(&bwu::negotiation(EventType::UpgradeFailure, request_path))
                    .await?;
                println!("BWU REQUEST_REFUSED");
            }
            "direct-request-silent" => {
                // Continue using Bluetooth and respond to keepalives past the
                // 15 s request deadline. Any second request fails the case.
                if time::timeout(Duration::from_secs(16), peer.next())
                    .await
                    .is_ok()
                {
                    return Err("unexpected response while ignoring Direct request".into());
                }
                println!("BWU REQUEST_IGNORED");
            }
            _ => {
                let host_case = match case.as_str() {
                    "direct-request" => "direct-password",
                    "direct-request-plaintext" => "direct-password-plaintext",
                    "direct-request-plaintext-cancel" => "direct-password-plaintext",
                    "direct-request-encrypted-cancel" => "direct-password",
                    "direct-request-plaintext-wrong-mode" => "direct-password-plaintext-wrong-mode",
                    "direct-request-encrypted-wrong-mode" => "direct-password-encrypted-wrong-mode",
                    "direct-request-failed" => "direct-password-refused",
                    "direct-request-unknown-channel" => "direct-password-unknown-channel",
                    "direct-request-dfs-channel" => "direct-password-dfs-channel",
                    "direct-request-bad-ssid" => "direct-password-bad-ssid",
                    "direct-request-change-before" => "direct-password-change-before",
                    "direct-request-change-after" => "direct-password-change-after",
                    "direct-request-cancel" => "direct-password-cancel",
                    "direct-request-kill" => "direct-password-kill",
                    _ => &case,
                };
                if !host(
                    &mut peer,
                    host_case,
                    destination,
                    expected_id.as_deref(),
                    &mut Received::default(),
                    None,
                    during,
                )
                .await?
                {
                    return Ok(());
                }
            }
        }
        if matches!(
            case.as_str(),
            "direct-request-plaintext-cancel" | "direct-request-encrypted-cancel"
        ) {
            let split = (bytes.len() / 2).min(64 * 1024);
            if split == 0 {
                return Err("expected file data before cancel".into());
            }
            peer.send(&chunk(42, bytes.len(), 0, &bytes[..split], false))
                .await?;
            peer.sharing(&wire::cancel()).await?;
            if peer.next().await?.disconnection.is_none() {
                return Err("expected disconnection after cancel".into());
            }
            require_closed_socket(&mut peer, Duration::from_secs(3)).await?;
            println!("BWU CANCELED");
            return Ok(());
        }
        let mut offset = end;
        for part in bytes[end..].chunks(64 * 1024) {
            peer.send(&chunk(42, bytes.len(), offset, part, false))
                .await?;
            offset += part.len();
        }
        peer.send(&chunk(42, bytes.len(), bytes.len(), &[], true))
            .await?;
        if peer.next().await?.r#type != Some(n::v1_frame::FrameType::Disconnection.into()) {
            return Err("completion".into());
        }
    } else {
        let intro = peer
            .read_sharing()
            .await?
            .introduction
            .ok_or("introduction")?;
        let meta = intro.file_metadata.first().ok_or("file metadata")?;
        let total = usize::try_from(meta.size.ok_or("size")?)?;
        let id = meta.payload_id.ok_or("payload id")?;
        println!("OFFER files {pin} {total}");
        // Before-payload cases offer before accepting: the daemon is reading its
        // consent response and cannot have started ordinary file writes yet.
        let direct_receiver = case.starts_with("direct-password");
        let in_flight = case == "in-flight" || direct_receiver;
        let measure = args.iter().any(|arg| arg == "--measure-direct");
        if measure && !direct_receiver {
            return Err("measurement requires a Direct receiver".into());
        }
        let out = PathBuf::from(option(args, "--out").ok_or("output directory")?);
        let path = out.join(
            PathBuf::from(meta.name.as_deref().ok_or("name")?)
                .file_name()
                .ok_or("basename")?,
        );
        let mut received = Received::default();
        if measure {
            std::fs::create_dir_all(&out)?;
            received.file = Some(File::create(&path)?);
        }
        if in_flight {
            peer.sharing(&wire::response(
                s::connection_response_frame::Status::Accept,
            ))
            .await?;
            receive_chunk(peer.next().await?, &mut received, id, total)?;
        }
        if !host(
            &mut peer,
            &case,
            destination,
            expected_id.as_deref(),
            &mut received,
            Some((id, total)),
            None,
        )
        .await?
        {
            return Ok(());
        }
        if direct_receiver && received.len == total {
            return Err("expected file bytes on the Direct socket".into());
        }
        if !in_flight {
            peer.sharing(&wire::response(
                s::connection_response_frame::Status::Accept,
            ))
            .await?;
        }
        let direct_start = received.len;
        let started = Instant::now();
        let mut largest_chunk = 0;
        loop {
            let frame = peer.next().await?;
            if measure {
                if let Some(chunk) = frame.payload_transfer.as_ref().and_then(|p| p.payload_chunk.as_ref()) {
                    largest_chunk = largest_chunk.max(chunk.body().len());
                }
            }
            if receive_chunk(frame, &mut received, id, total)? {
                break;
            }
        }
        if measure {
            let bytes = received.len - direct_start;
            let rate = bytes as f64 / started.elapsed().as_secs_f64() / 1_000_000.0;
            println!("DIRECT_THROUGHPUT {bytes} {largest_chunk} {rate:.1}");
        } else {
            std::fs::create_dir_all(&out)?;
            std::fs::write(path, received.bytes)?;
        }
        // Confirm persistence on the active link before waiting for the sender's
        // reply. The sender may otherwise wait out its completion ceiling.
        peer.send(&wire::disconnect()).await?;
        if peer.next().await?.r#type != Some(n::v1_frame::FrameType::Disconnection.into()) {
            return Err("completion".into());
        }
    }
    println!("RESULT Finished");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pair(encrypted: bool) -> (Peer<tokio::io::DuplexStream>, Peer<tokio::io::DuplexStream>) {
        let (client, init) = ClientHandshake::start().unwrap();
        let (server, reply) = ServerHandshake::start(&init).unwrap();
        let (keys, finish) = client.finish(&reply).unwrap();
        let remote = server.finish(&finish).unwrap();
        let (a, b) = tokio::io::duplex(4096);
        let peer = |socket, channel| Peer {
            socket,
            channel,
            assembler: Assembler::default(),
            decoder: qs::framing::Decoder::default(),
            pending: Vec::new(),
        };
        (
            peer(a, encrypted.then(|| keys.channel(false))),
            peer(b, encrypted.then(|| remote.channel(true))),
        )
    }

    #[tokio::test]
    async fn cancel_close_accepts_eof_or_one_disconnection() {
        for encrypted in [false, true] {
            for polite in [false, true] {
                let (mut peer, mut remote) = pair(encrypted);
                if polite {
                    remote.send(&wire::disconnect()).await.unwrap();
                }
                drop(remote);
                tokio::time::timeout(Duration::from_secs(1), peer.closed_after_cancel())
                    .await
                    .unwrap()
                    .unwrap();
            }
        }
    }

    #[tokio::test]
    async fn cancel_close_rejects_other_frames_and_second_disconnection() {
        for encrypted in [false, true] {
            for extra in [false, true] {
                let (mut peer, mut remote) = pair(encrypted);
                remote.send(&wire::disconnect()).await.unwrap();
                if extra {
                    remote.send(&wire::disconnect()).await.unwrap();
                } else {
                    // A frame with the disconnect payload but the wrong type fails too.
                    let mut frame = wire::disconnect();
                    frame.v1.as_mut().unwrap().r#type =
                        Some(n::v1_frame::FrameType::KeepAlive.into());
                    let (mut other, mut sender) = pair(encrypted);
                    sender.send(&frame).await.unwrap();
                    drop(sender);
                    assert!(other.closed_after_cancel().await.is_err());
                    remote.send(&wire::keepalive(false)).await.unwrap();
                }
                drop(remote);
                assert!(peer.closed_after_cancel().await.is_err());
            }
        }
    }

    #[tokio::test]
    async fn cancel_disconnection_still_requires_transport_close() {
        for encrypted in [false, true] {
            let (mut peer, mut remote) = pair(encrypted);
            remote.send(&wire::disconnect()).await.unwrap();
            assert!(
                tokio::time::timeout(Duration::from_millis(20), peer.closed_after_cancel())
                    .await
                    .is_err()
            );
            drop(remote);
        }
    }
}
