use andromeda_connect_proto::Packet;
pub fn ring() -> Packet {
    super::packet("findmyphone.request", serde_json::json!({}))
}
