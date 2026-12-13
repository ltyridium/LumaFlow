import { computed, reactive, watch } from "vue";
import type { WireFormat } from "../types/luma";
import { tr } from "./preferences";

export const outputFormats = computed(() => ({
  dmx128: "2.4G · DMX128",
  dmx240: "2.4G · DMX240",
  "tlv-d8": "433 · 10CH TLV",
  rf433: "433 · OOK",
  "ble-state": tr("BLE v1 单色", "BLE v1 single color"),
}));

const key = "lumaflow.studio.hardware.v1";
const defaults = {
  target: "dmx128" as WireFormat,
  udp: true,
  address: "",
  port: "",
  baud: 512000,
  offset_ms: 0,
};

function readHardware(): typeof defaults {
  const raw = localStorage.getItem(key);
  if (!raw) return { ...defaults };
  try {
    return { ...defaults, ...JSON.parse(raw) };
  } catch {
    return { ...defaults };
  }
}

export const hardware = reactive(readHardware());
watch(hardware, (settings) => localStorage.setItem(key, JSON.stringify(settings)));

export interface Calibration {
  gamma: number;
  gain: number[];
  curves: number[][];
}

export const endpoint = computed(() =>
  hardware.udp ? "UDP " + hardware.address.trim() : "Serial " + hardware.port,
);
const calibrationKey = (link: string) => `lumaflow.studio.calibration.v1.${hardware.target}.${link}`;

export function readCalibration(link = endpoint.value): Calibration | null {
  const raw = localStorage.getItem(calibrationKey(link));
  return raw ? JSON.parse(raw) : null;
}

export function saveCalibration(profile: Calibration) {
  localStorage.setItem(calibrationKey(endpoint.value), JSON.stringify(profile));
}
