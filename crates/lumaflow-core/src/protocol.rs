use crate::eval::{quantize_rgb4, quantize_rgb565, Frame};
use crate::model::{Project, Rgb};
use crate::CoreError;

pub const TLV_HEAD_H: u8 = 0xEB;
pub const TLV_HEAD_L: u8 = 0x90;
pub const TLV_TAIL: u8 = 0xED;

pub const CMD_READ_SUMMARY: u8 = 0xB0;
pub const CMD_READ_CONFIG: u8 = 0xB1;
pub const CMD_WRITE_CONFIG: u8 = 0xB2;
pub const CMD_ENTER_OTA: u8 = 0xB7;

pub fn check_rx_image(bytes: &[u8]) -> Result<(), CoreError> {
    if bytes.len() < 32 || bytes.len() > 319472 || bytes.len() % 16 != 0 || &bytes[0..4] != b"LAPP" {
        return Err(CoreError::ProtocolError("RX 镜像头或长度无效".into()))
    }
    let word = |offset| u32::from_le_bytes(bytes[offset..offset+4].try_into().unwrap());
    if word(4) as usize != bytes.len() || word(12) != 0 || word(8) != crc32fast::hash(&bytes[16..]) {
        return Err(CoreError::ProtocolError("镜像长度、保留字段或 CRC32 错误".into()))
    }
    Ok(())
}
pub const CMD_STREAM_10CH: u8 = 0xD8;
pub const CMD_SEND_DMX_FRAME: u8 = 0xE4;
pub const CMD_SEND_STATE_24G: u8 = 0xEA;

pub const RF433_SYSTEM_ID: u8 = 0xD8;
pub const RF433_DEFAULT_CHECKSUM_OFFSET: u8 = 0x96;

/// Encode a TLV frame: `EB 90 LEN CMD PAYLOAD... SUM ED`
/// where `LEN = 1 + payload.len()` and `SUM = (LEN + CMD + sum(PAYLOAD)) & 0xFF`.
pub fn build_tlv(cmd: u8, payload: &[u8]) -> Result<Vec<u8>, CoreError> {
    if payload.len() > 254 {
        return Err(CoreError::ProtocolError(format!(
            "TLV payload too large: {} bytes (max 254)",
            payload.len()
        )));
    }
    let len = (1 + payload.len()) as u8;
    let sum: u8 = payload
        .iter()
        .fold(len.wrapping_add(cmd), |acc, &b| acc.wrapping_add(b));

    let mut out = Vec::with_capacity(payload.len() + 6);
    out.push(TLV_HEAD_H);
    out.push(TLV_HEAD_L);
    out.push(len);
    out.push(cmd);
    out.extend_from_slice(payload);
    out.push(sum);
    out.push(TLV_TAIL);
    Ok(out)
}

pub fn parse_tlv(bytes: &[u8]) -> Result<(u8, Vec<u8>), CoreError> {
    if bytes.len() < 6 {
        return Err(CoreError::ProtocolError("TLV frame too short".into()));
    }
    if bytes[0] != TLV_HEAD_H || bytes[1] != TLV_HEAD_L {
        return Err(CoreError::ProtocolError("invalid TLV header".into()));
    }
    let len = bytes[2] as usize;
    let expected_total = len + 5;
    if len == 0 || bytes.len() != expected_total {
        return Err(CoreError::ProtocolError(format!(
            "TLV length mismatch: expected {expected_total}, got {}",
            bytes.len()
        )));
    }
    if bytes[expected_total - 1] != TLV_TAIL {
        return Err(CoreError::ProtocolError("invalid TLV tail".into()));
    }
    let cmd = bytes[3];
    let payload = &bytes[4..expected_total - 2];
    let expected_sum: u8 = payload
        .iter()
        .fold((len as u8).wrapping_add(cmd), |acc, &b| acc.wrapping_add(b));
    let actual_sum = bytes[expected_total - 2];
    if expected_sum != actual_sum {
        return Err(CoreError::ProtocolError(format!(
            "TLV checksum mismatch: expected 0x{expected_sum:02X}, got 0x{actual_sum:02X}"
        )));
    }
    Ok((cmd, payload.to_vec()))
}

/// Encode TLV `0xD8` 10-channel STREAM frame (26 bytes total).
/// Each entry is `(func_2bit, Rgb)`.
pub fn encode_tlv_d8_stream(channels: &[(u8, Rgb); 10]) -> Vec<u8> {
    let mut payload = [0u8; 20];
    for (i, &(func, rgb)) in channels.iter().enumerate() {
        let (r4, g4, b4) = quantize_rgb4(rgb);
        payload[i * 2] = ((func & 0x03) << 4) | (r4 & 0x0F);
        payload[i * 2 + 1] = ((g4 & 0x0F) << 4) | (b4 & 0x0F);
    }
    build_tlv(CMD_STREAM_10CH, &payload).expect("20-byte payload fits in TLV")
}

/// Map an evaluated frame onto legacy 10 channels via `Fixture.legacy_channel`.
pub fn frame_to_legacy_10ch(project: &Project, frame: &Frame) -> [(u8, Rgb); 10] {
    let mut channels = [(0u8, Rgb::BLACK); 10];
    for fixture in &project.fixtures {
        if let Some(ch) = fixture.legacy_channel {
            if (ch as usize) < 10 {
                if let Some(&rgb) = frame.fixtures.get(&fixture.id) {
                    let function = frame.legacy_functions.get(&fixture.id).copied().unwrap_or(0);
                    channels[ch as usize] = (function & 3, rgb);
                }
            }
        }
    }
    channels
}

/// Encode 2.4G LDMX-2G RGB565 little-endian payload (e.g. 128 bytes for CH592 3.0.1, or 240 bytes).
pub fn encode_dmx_rgb565_payload(project: &Project, frame: &Frame, byte_len: usize) -> Vec<u8> {
    let mut buf = vec![0u8; byte_len];
    for fixture in &project.fixtures {
        if let Some(ch) = fixture.dmx_channel {
            let offset = ch as usize;
            if offset % 2 == 0 && offset + 1 < byte_len {
                if let Some(rgb) = frame.display_rgb(&fixture.id) {
                    let v = quantize_rgb565(rgb).to_le_bytes();
                    buf[offset] = v[0];
                    buf[offset + 1] = v[1];
                }
            }
        }
    }
    buf
}

/// Wrap a 2.4G DMX payload into TLV `0xE4` (`SEND_DMX_FRAME`).
pub fn encode_tlv_e4_dmx(dmx_payload: &[u8]) -> Result<Vec<u8>, CoreError> {
    build_tlv(CMD_SEND_DMX_FRAME, dmx_payload)
}

/// CH592 RX 3.0.1 persistent fixture configuration (TLV `B1` / `B2`, 7 bytes).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RxFixtureConfig {
    pub universe: u8,
    pub dmx_start_channel: u16,
    pub fixture_profile: u8,
    pub brightness_limit: u8,
    pub gamma_profile: u8,
    pub fixture_id: u8,
}

impl Default for RxFixtureConfig {
    fn default() -> Self {
        Self {
            universe: 0,
            dmx_start_channel: 0,
            fixture_profile: 1,
            brightness_limit: 128,
            gamma_profile: 0,
            fixture_id: 0,
        }
    }
}

pub fn encode_tlv_b1_read_config() -> Vec<u8> {
    build_tlv(CMD_READ_CONFIG, &[]).expect("empty payload fits in TLV")
}

pub fn encode_tlv_b2_write_config(cfg: RxFixtureConfig) -> Vec<u8> {
    let ch = cfg.dmx_start_channel.to_le_bytes();
    let payload = [
        cfg.universe,
        ch[0],
        ch[1],
        cfg.fixture_profile,
        cfg.brightness_limit,
        cfg.gamma_profile,
        cfg.fixture_id,
    ];
    build_tlv(CMD_WRITE_CONFIG, &payload).expect("7-byte payload fits in TLV")
}

/// 433MHz OOK 21-byte air frame (`0xD8` + 10x14-bit MSB-first + 12-bit pad + checksum).
pub fn encode_rf433_ook_frame(channels: &[(u8, Rgb); 10], checksum_offset: u8) -> [u8; 21] {
    let mut frame = [0u8; 21];
    frame[0] = RF433_SYSTEM_ID;

    let mut bit_pos: usize = 8; // start at byte 1, MSB first
    for &(func, rgb) in channels {
        let (r4, g4, b4) = quantize_rgb4(rgb);
        let word: u16 = (((func & 0x03) as u16) << 12)
            | (((r4 & 0x0F) as u16) << 8)
            | (((g4 & 0x0F) as u16) << 4)
            | ((b4 & 0x0F) as u16);

        for shift in (0..14).rev() {
            let bit = ((word >> shift) & 1) as u8;
            let byte_idx = bit_pos / 8;
            let bit_in_byte = 7 - (bit_pos % 8);
            frame[byte_idx] |= bit << bit_in_byte;
            bit_pos += 1;
        }
    }

    let sum: u8 = frame[0..20]
        .iter()
        .fold(0u8, |acc, &b| acc.wrapping_add(b));
    frame[20] = sum.wrapping_add(checksum_offset);
    frame
}

/// CRC16-CCITT-FALSE: poly 0x1021, init 0xFFFF, no reflection, xorout 0x0000.
pub fn crc16_ccitt_false(data: &[u8]) -> u16 {
    let mut crc: u16 = 0xFFFF;
    for &b in data {
        crc ^= (b as u16) << 8;
        for _ in 0..8 {
            if (crc & 0x8000) != 0 {
                crc = (crc << 1) ^ 0x1021;
            } else {
                crc <<= 1;
            }
        }
    }
    crc
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum BleBroadcastEffect {
    Off = 0,
    Solid = 1,
}

/// BLE connectionless broadcast `StateWord v1` (16 bytes, CH592 firmware 3.0.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BleStateWordV1 {
    pub effect: BleBroadcastEffect,
    pub group: u8,
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub w: u8,
    pub input_brightness: u8,
    pub session: u16,
    pub sequence: u16,
}

impl BleStateWordV1 {
    pub fn encode_bytes(&self) -> [u8; 16] {
        let mut buf = [0u8; 16];
        buf[0] = 0x4C; // 'L'
        buf[1] = 0x46; // 'F'
        // version=1 (bits 7..6), effect (bits 5..2), flags=0 (bits 1..0)
        buf[2] = (1 << 6) | (((self.effect as u8) & 0x0F) << 2);
        buf[3] = self.group;
        buf[4] = self.r;
        buf[5] = self.g;
        buf[6] = self.b;
        buf[7] = self.w;
        buf[8] = self.input_brightness.min(100);
        buf[9] = 0; // param must be 0 in v1
        let sess = self.session.to_le_bytes();
        buf[10] = sess[0];
        buf[11] = sess[1];
        let seq = self.sequence.to_le_bytes();
        buf[12] = seq[0];
        buf[13] = seq[1];
        let crc = crc16_ccitt_false(&buf[0..14]).to_le_bytes();
        buf[14] = crc[0];
        buf[15] = crc[1];
        buf
    }

    /// Format as a 128-bit Service UUID string for Android/iOS BLE advertising APIs
    /// (full 16-byte reversal so on-air LSB-first UUID bytes match `encode_bytes()`).
    pub fn to_mobile_uuid(&self) -> String {
        let mut rev = self.encode_bytes();
        rev.reverse();
        format!(
            "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
            rev[0], rev[1], rev[2], rev[3],
            rev[4], rev[5],
            rev[6], rev[7],
            rev[8], rev[9],
            rev[10], rev[11], rev[12], rev[13], rev[14], rev[15],
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tlv_d8_all_red_matches_firmware_3_0_1_vector() {
        let channels = [(0u8, Rgb::new(255, 0, 0)); 10];
        let tlv = encode_tlv_d8_stream(&channels);
        let expected: Vec<u8> = vec![
            0xEB, 0x90, 0x15, 0xD8,
            0x0F, 0x00, 0x0F, 0x00, 0x0F, 0x00, 0x0F, 0x00, 0x0F, 0x00,
            0x0F, 0x00, 0x0F, 0x00, 0x0F, 0x00, 0x0F, 0x00, 0x0F, 0x00,
            0x83, 0xED,
        ];
        assert_eq!(tlv, expected);
        let (cmd, payload) = parse_tlv(&tlv).unwrap();
        assert_eq!(cmd, CMD_STREAM_10CH);
        assert_eq!(payload.len(), 20);
    }

    #[test]
    fn tlv_b1_and_b2_match_firmware_3_0_1_vectors() {
        assert_eq!(
            encode_tlv_b1_read_config(),
            vec![0xEB, 0x90, 0x01, 0xB1, 0xB2, 0xED]
        );
        assert_eq!(
            encode_tlv_b2_write_config(RxFixtureConfig::default()),
            vec![0xEB, 0x90, 0x08, 0xB2, 0x00, 0x00, 0x00, 0x01, 0x80, 0x00, 0x00, 0x3B, 0xED]
        );
    }

    #[test]
    fn ble_stateword_v1_matches_firmware_3_0_1_vector() {
        let sw = BleStateWordV1 {
            effect: BleBroadcastEffect::Solid,
            group: 0,
            r: 255,
            g: 0,
            b: 0,
            w: 0,
            input_brightness: 100,
            session: 0x1234,
            sequence: 1,
        };
        assert_eq!(
            sw.encode_bytes(),
            [
                0x4C, 0x46, 0x44, 0x00, 0xFF, 0x00, 0x00, 0x00,
                0x64, 0x00, 0x34, 0x12, 0x01, 0x00, 0xA3, 0x5D,
            ]
        );
        assert_eq!(sw.to_mobile_uuid(), "5da30001-1234-0064-0000-00ff0044464c");
    }

    #[test]
    fn rf433_ook_frame_checksum_and_length() {
        let channels = [(0u8, Rgb::BLACK); 10];
        let frame = encode_rf433_ook_frame(&channels, RF433_DEFAULT_CHECKSUM_OFFSET);
        assert_eq!(frame[0], 0xD8);
        assert_eq!(frame[20], 0xD8u8.wrapping_add(0x96)); // 0x6E
    }
}
