<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Play, RefreshCw, Square, Palette } from "lucide-vue-next";
import { invoke } from "../api/studio";
import { hardware as hw, outputFormats } from "../stores/hardware";
import { tr } from "../stores/preferences";
import { fail, poll, send, snap, state as s, syncOutput } from "../stores/studio";
import CalibrationDialog from "./CalibrationDialog.vue";
import LightOffset from "./LightOffset.vue";

const ports = ref<string[]>([]);
const scanning = ref(false);
const busy = ref(false);
const calibrating = ref(false);
const error = ref("");
const missingPort = computed(() => !!hw.port && !ports.value.includes(hw.port));
const ready = computed(() => {
  if (s.output.target === "ble-state" && !s.output.source) return false;
  return hw.udp
    ? !!hw.address.trim()
    : !!hw.port &&
        !scanning.value &&
        !missingPort.value &&
        Number.isInteger(hw.baud) &&
        hw.baud > 0;
});
const locked = computed(() => snap.value.connected || busy.value);
const connection = computed(() =>
  snap.value.connected
    ? hw.udp
      ? tr("UDP 发送中", "Sending via UDP")
      : hw.port + tr(" 发送中", " sending")
    : tr("未连接", "Disconnected"),
);
async function scan() {
  if (scanning.value) return;
  scanning.value = true;
  error.value = "";
  try {
    ports.value = await invoke<string[]>("ports");
  } catch (e) {
    ports.value = [];
    error.value = String(e);
    fail(e);
  } finally {
    scanning.value = false;
  }
}
watch(
  () => hw.udp,
  (udp) => {
    error.value = "";
    if (!udp) void scan();
  },
  { immediate: true },
);

async function output(action: "connect" | "disconnect" | "off") {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    if (action === "connect") {
      await invoke("connect", {
        address: hw.udp ? hw.address.trim() : hw.port,
        baud: hw.udp ? null : hw.baud,
      });
      await poll();
    } else await send(action);
  } catch (e) {
    error.value = String(e);
    fail(e);
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <section class="hardware-settings">
    <div class="row output-state">
      <span class="status-dot" :class="{ online: snap.connected }" />
      <strong>{{ connection }}</strong>
      <small v-if="snap.connected"
        >{{ snap.fps.toFixed(1) }} Hz · {{ snap.sent }} {{ tr("帧", "frames") }}</small
      >
      <i />
      <template v-if="snap.connected">
        <button :disabled="busy" @click="output('disconnect')">
          <Square />{{ tr("停止发送 · 保留灯态", "Stop and hold") }}
        </button>
        <button class="danger" :disabled="busy" @click="output('off')">
          {{ tr("熄灯并断开", "Lights off and disconnect") }}
        </button>
      </template>
      <button v-else class="start" :disabled="busy || !ready" @click="output('connect')">
        <Play />{{ tr("开启输出", "Enable output") }}
      </button>
    </div>
    <div v-if="error" role="alert" class="danger">{{ error }}</div>
    <div v-for="issue in snap.issues" :key="issue" class="danger">{{ issue }}</div>
    <div class="hardware-card routing">
      <div class="field">
        <label for="output-target">{{ tr("输出目标", "Output target") }}</label>
        <select
          id="output-target"
          v-model="s.output.target"
          :disabled="locked"
          @change="syncOutput"
        >
          <option v-for="(v, k) in outputFormats" :key="k" :value="k">{{ v }}</option>
        </select>
      </div>
      <div class="field">
        <span>{{ tr("连接方式", "Connection") }}</span>
        <div class="tabs" role="group" :aria-label="tr('连接方式', 'Connection')">
          <button
            :disabled="locked"
            :class="{ active: hw.udp }"
            :aria-pressed="hw.udp"
            @click="hw.udp = true"
          >
            UDP
          </button>
          <button
            :disabled="locked"
            :class="{ active: !hw.udp }"
            :aria-pressed="!hw.udp"
            @click="hw.udp = false"
          >
            {{ tr("串口", "Serial") }}
          </button>
        </div>
      </div>
      <div v-if="hw.udp" class="field wide">
        <label for="udp-address"
          >{{ tr("发射器地址", "Transmitter address") }}
          <small>{{ tr("UDP 无接收确认", "UDP has no acknowledgment") }}</small>
        </label>
        <input
          id="udp-address"
          v-model.trim="hw.address"
          :disabled="locked"
          :placeholder="tr('IP 地址:端口', 'IP address:port')"
        />
      </div>
      <template v-else>
        <div class="field">
          <label for="serial-port">{{ tr("串口", "Serial port") }}</label>
          <div class="row">
            <select
              id="serial-port"
              v-model="hw.port"
              :disabled="locked || scanning"
              :aria-label="tr('串口', 'Serial port')"
            >
              <option value="" disabled>{{ tr("请选择串口", "Select a serial port") }}</option>
              <option v-if="missingPort" :value="hw.port" disabled>
                {{ hw.port }} · {{ tr("未检测到", "Unavailable") }}
              </option>
              <option v-for="p in ports" :key="p">{{ p }}</option>
            </select>
            <button
              :disabled="scanning || locked"
              @click="scan"
              :title="tr('刷新串口', 'Refresh ports')"
              :aria-label="tr('刷新串口', 'Refresh ports')"
            >
              <RefreshCw />
            </button>
          </div>
        </div>
        <div class="field">
          <label for="serial-baud">{{ tr("波特率", "Baud rate") }}</label>
          <input
            id="serial-baud"
            v-model.number="hw.baud"
            type="number"
            min="1"
            :disabled="locked"
          />
        </div>
      </template>
      <div v-if="s.preview === 'ble-state' || s.output.target === 'ble-state'" class="field wide">
        <label for="ble-source">{{
          tr("BLE v1 全场单色 · 取样源", "BLE v1 single color · Sample source")
        }}</label>
        <select id="ble-source" v-model="s.output.source" :disabled="locked" @change="syncOutput">
          <option :value="null" disabled>{{ tr("请选择取样源", "Choose a source") }}</option>
          <option v-for="f in s.p!.fixtures" :key="f.id" :value="f.id">{{ f.name }}</option>
          <option v-for="g in s.p!.groups" :key="g.id" :value="'group:' + g.id">
            {{ g.name }} · {{ tr("分组主色", "Group color") }}
          </option>
        </select>
        <small>{{
          tr(
            "仅输出 StateWord 原始字节，需适配的广播载体。",
            "Raw StateWord bytes require a compatible broadcaster.",
          )
        }}</small>
      </div>
    </div>
    <div class="hardware-card">
      <LightOffset />
    </div>
    <div class="row output-tools">
      <details v-if="snap.wire">
        <summary>{{ tr("输出帧预览", "Output frame preview") }}</summary>
        <code
          >{{ snap.wire.uuid }}
          {{
            snap.wire.bytes
              .map((x) => x.toString(16).padStart(2, "0"))
              .join(" ")
              .toUpperCase()
          }}</code
        >
      </details>
      <i />
      <button @click="calibrating = true">
        <Palette />{{ tr("LED 色彩校准…", "LED calibration…") }}
      </button>
    </div>
    <CalibrationDialog v-if="calibrating" @close="calibrating = false" />
  </section>
</template>
<style scoped>
.hardware-settings {
  padding: 16px 22px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}
.hardware-card {
  padding: 14px 16px;
  border: 1px solid #323949;
  border-radius: 7px;
  background: #1b1f29;
}
.output-state {
  min-height: 34px;
  flex-wrap: wrap;
  font-variant-numeric: tabular-nums;
}
.output-state strong {
  font-size: 14px;
}
.output-state button {
  padding-inline: 12px;
}
.output-state .start {
  color: white;
  background: #2868cb;
  border-color: #3983ec;
}
.start:enabled:hover {
  background: #357ae2;
}
.routing {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 18px;
}
.field {
  display: grid;
  min-width: 0;
  gap: 5px;
}
.field label,
.field > span {
  color: #c2cada;
  font-size: 12px;
}
.field input,
.field select {
  width: 100%;
  min-height: 32px;
}
.wide {
  grid-column: 1 / -1;
}
.output-tools {
  align-items: start;
}
details {
  min-width: 0;
}
summary {
  cursor: pointer;
  padding-block: 6px;
  color: #b5c2d8;
}
code {
  display: block;
  font:
    12px/1.55 Consolas,
    monospace;
  border-radius: 5px;
  margin-top: 4px;
}
.danger {
  overflow-wrap: anywhere;
}
@media (max-width: 720px) {
  .routing {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
