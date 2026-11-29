//! Test-only Quick Share peer driven by the reference implementation (rqs_lib).
//!
//! quickshare-peer receive --out DIR [--decline] [--name NAME] [--port N] [--invisible]
//!     Listens (rqs also advertises over its own mDNS), prints `PORT <n>`, then for an offer
//!     `OFFER <kind> <pin> <total-bytes>`, answers it, and prints `RESULT <state>` at the end.
//! quickshare-peer send --addr IP:PORT [--text TEXT | --url URL] [--invisible] [FILE...]
//!     Sends to a listener directly (no discovery), prints `PIN <pin>` once known and
//!     `RESULT <state>` at the end.
//! --invisible uses Visibility::Invisible in either mode, so rqs never registers mDNS.
//! --interop-modes lists the available rqs_lib modes for the integration rig.
//! --upgrade CASE uses a scripted BWU peer (send/receive or 3C-3 client cases).
//! --upgrade direct-request[-failed|-refused|-silent] waits for a Wi-Fi Direct request.
//! --upgrade direct-request-blocked checks that no Wi-Fi Direct request arrives.
//! receive --upgrade direct-password[-plaintext] initiates Direct after accepting the file.
//! Cases: before, in-flight, no-ack, unreachable, early, no-safe, second, direct, hotspot.
//! Supply --upgrade-ip IP and --file FILE (send) or --out DIR (receive).
//! Exit status 0 when the transfer finished, 1 otherwise. Output lines are stable for scripts.

mod upgrade;

use std::path::PathBuf;
use std::time::Duration;

use rqs_lib::channel::{ChannelMessage, Message, TransferAction, TransferKind};
use rqs_lib::{OutboundPayload, SendInfo, TextPayloadType, TransferState, Visibility, RQS};

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
}

fn terminal(state: &TransferState) -> bool {
    matches!(
        state,
        TransferState::Finished | TransferState::Rejected | TransferState::Cancelled | TransferState::Disconnected
    )
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt().with_writer(std::io::stderr).init();
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).is_some_and(|arg| arg == "--interop-modes") {
        println!("MODES receive send");
        return;
    }
    if args.iter().any(|a| a == "--bwu-version") { println!("BWU 4A.1"); return; }
    if args.iter().any(|a| a == "--lan-offer-version") { println!("BWU 3C-3"); return; }
    if args.iter().any(|a| a == "--hotspot-version") { println!("BWU 3C-4 Rev 1"); return; }
    if args.iter().any(|a| a == "--direct-request-version") { println!("BWU 3C Rev 9"); return; }
    if args.iter().any(|a| a == "--upgrade") {
        let seconds = if args.iter().any(|a| a.starts_with("hotspot-client-")) {
            55
        } else if args.iter().any(|a| a.starts_with("direct-")) { 45 } else { 35 };
        let result = tokio::time::timeout(Duration::from_secs(seconds), upgrade::run(&args)).await;
        if !matches!(result, Ok(Ok(()))) {
            eprintln!("BWU scripted peer failed: {result:?}");
            std::process::exit(1);
        }
        return;
    }
    let mode = args.get(1).cloned().unwrap_or_default();
    let name = arg(&args, "--name").unwrap_or_else(|| "Peer".into());
    let port = arg(&args, "--port").and_then(|p| p.parse().ok());
    let out = arg(&args, "--out").map(PathBuf::from);
    let timeout = Duration::from_secs(arg(&args, "--timeout").and_then(|t| t.parse().ok()).unwrap_or(60));

    let visibility = if args.iter().any(|a| a == "--invisible") { Visibility::Invisible } else { Visibility::Visible };
    let mut rqs = RQS::new(visibility, port, out, Some(name.clone()));
    let (send_tx, _) = rqs.run().await.expect("rqs run");
    let mut rx = rqs.message_sender.subscribe();
    println!("PORT {}", rqs.port_number.unwrap_or(0));

    if mode == "send" {
        let addr = arg(&args, "--addr").expect("--addr IP:PORT");
        let ob = if let Some(text) = arg(&args, "--text") {
            OutboundPayload::Text { text, text_type: TextPayloadType::Text }
        } else if let Some(text) = arg(&args, "--url") {
            OutboundPayload::Text { text, text_type: TextPayloadType::Url }
        } else {
            let files: Vec<String> = args.iter().skip(2).filter(|a| !a.starts_with("--"))
                .filter(|a| Some(*a) != arg(&args, "--addr").as_ref() && Some(*a) != arg(&args, "--name").as_ref()
                    && Some(*a) != arg(&args, "--timeout").as_ref())
                .cloned().collect();
            OutboundPayload::Files(files)
        };
        send_tx.send(SendInfo { id: "peer-send".into(), name: "Andromeda".into(), addr, ob }).await.expect("queue send");
    } else if mode != "receive" {
        eprintln!("usage: quickshare-peer receive|send ...");
        std::process::exit(2);
    }
    let decline = args.iter().any(|a| a == "--decline");
    let mut pin_shown = false;

    let result = tokio::time::timeout(timeout, async {
        loop {
            let Ok(ChannelMessage { id, msg }) = rx.recv().await else { return "Disconnected".to_string() };
            let Message::Client(client) = msg else { continue };
            let Some(state) = client.state.clone() else { continue };
            let meta = client.metadata.clone();
            if !pin_shown {
                if let Some(pin) = meta.as_ref().and_then(|m| m.pin_code.clone()) {
                    if client.kind == TransferKind::Outbound {
                        println!("PIN {pin}");
                        pin_shown = true;
                    }
                }
            }
            if client.kind == TransferKind::Inbound && state == TransferState::WaitingForUserConsent {
                let m = meta.expect("metadata with consent");
                println!("OFFER {:?} {} {}", m.payload_kind, m.pin_code.unwrap_or_default(), m.total_bytes);
                let action = if decline { TransferAction::ConsentDecline } else { TransferAction::ConsentAccept };
                let _ = rqs.message_sender.send(ChannelMessage { id, msg: Message::Lib { action } });
                continue;
            }
            if terminal(&state) {
                if let Some(payload) = meta.and_then(|m| m.payload) {
                    println!("PAYLOAD {payload:?}");
                }
                return format!("{state:?}");
            }
        }
    })
    .await
    .unwrap_or_else(|_| "Timeout".into());
    println!("RESULT {result}");
    if result == "Rejected" {
        // rqs_lib reports Rejected before it sends the Reject response; let it go out.
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    rqs.stop().await;
    std::process::exit(if result == "Finished" { 0 } else { 1 });
}
