<script setup lang="ts">
import { ref, useId } from "vue";
import { hardware } from "../stores/hardware";
import { tr } from "../stores/preferences";
import { send } from "../stores/studio";

const fieldId = useId();
// Preserve partially typed signs and empty text through playback updates.
const draft = ref<string>();
const invalid = ref(false);

function cancel() {
  draft.value = undefined;
  invalid.value = false;
}

function apply(ms: number) {
  cancel();
  hardware.offset_ms = ms;
  return send("offset", { ms });
}

function commit() {
  if (draft.value === undefined) return;
  const text = draft.value.trim().replace(/^−/, "-");
  const ms = Number(text);
  if (!/^[+-]?\d+$/.test(text) || Math.abs(ms) > 1000) {
    invalid.value = true;
    return;
  }
  return apply(ms);
}

function keydown(event: KeyboardEvent) {
  if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === "Escape") cancel();
  else return commit();
}
</script>

<template>
  <div class="light-offset">
    <div class="offset-head">
      <label :for="fieldId">{{ tr("声光补偿", "Light offset") }}</label>
      <input
        :id="fieldId"
        class="offset-value"
        type="text"
        inputmode="numeric"
        autocomplete="off"
        spellcheck="false"
        :aria-label="tr('声光补偿（毫秒）', 'Light offset in milliseconds')"
        :aria-describedby="fieldId + '-hint'"
        :aria-invalid="invalid"
        :value="draft ?? hardware.offset_ms"
        @input="
          draft = ($event.target as HTMLInputElement).value;
          invalid = false;
        "
        @keydown="keydown"
        @blur="commit"
      />
      <span aria-hidden="true">ms</span>
      <button type="button" @pointerdown="cancel" @click="apply(0)">
        {{ tr("归零", "Reset") }}
      </button>
    </div>
    <div class="offset-scale">
      <span>{{ tr("延后", "Later") }}</span>
      <input
        type="range"
        min="-1000"
        max="1000"
        step="1"
        :aria-label="tr('声光补偿', 'Light offset')"
        :aria-valuetext="hardware.offset_ms + ' ms'"
        :value="hardware.offset_ms"
        @pointerdown="cancel"
        @input="apply(($event.target as HTMLInputElement).valueAsNumber)"
      />
      <span>{{ tr("提前", "Earlier") }}</span>
    </div>
    <small :id="fieldId + '-hint'" aria-live="polite" :class="{ invalid }">
      {{
        invalid
          ? tr("请输入 −1000 到 1000 之间的整数。", "Enter a whole number from −1000 to 1000.")
          : tr(
              "正值让灯光提前，负值让灯光延后。",
              "Positive values advance the lights. Negative values delay them.",
            )
      }}
    </small>
  </div>
</template>

<style scoped>
.light-offset {
  display: grid;
  gap: 6px;
}
.offset-head,
.offset-scale {
  display: grid;
  align-items: center;
  gap: 8px;
}
.offset-head {
  grid-template-columns: 1fr 82px auto auto;
}
.offset-value {
  text-align: right;
  font-variant-numeric: tabular-nums;
  user-select: text;
}
.offset-head button {
  margin-left: 6px;
  min-width: 62px;
}
.offset-scale {
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 12px;
}
.offset-scale input {
  width: 100%;
  margin: 0;
  cursor: pointer;
}
.offset-scale,
.offset-head span,
small {
  color: #aab3c3;
  font-size: 12px;
}
.offset-value[aria-invalid="true"] {
  border-color: #ff8585;
  outline-color: #ff8585;
}
.invalid {
  color: #ff8585;
}
</style>
