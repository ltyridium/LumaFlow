<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { DialogDescription } from "reka-ui";
import { Redo2, Undo2 } from "lucide-vue-next";
import { tr } from "../stores/preferences";
import { state as s, historyLimit, undo, fail } from "../stores/studio";

const pending = defineModel<boolean>("pending", { required: true });
const steps = computed(() => [...s.past, ...[...s.future].reverse()]);
const list = ref<HTMLElement>();
function revealCurrent() {
  list.value?.querySelector(".cursor")?.scrollIntoView?.({ block: "nearest" });
}
onMounted(revealCurrent);

async function jump(index: number) {
  if (pending.value) return;
  const redo = index >= s.past.length;
  const from = redo ? s.future : s.past;
  const count = redo ? index - s.past.length + 1 : s.past.length - index;
  pending.value = true;
  try {
    // An external reload can reset the history while Studio applies a step.
    for (const step of from.slice(-count).reverse()) {
      if (from.at(-1) !== step) break;
      await undo(redo);
    }
    revealCurrent();
  } catch (e) {
    fail(e);
  } finally {
    pending.value = false;
  }
}
</script>
<template>
  <div class="row">
    <button :disabled="!s.past.length || pending" @click="jump(s.past.length - 1)">
      <Undo2 />{{ tr("撤销", "Undo") }}
    </button>
    <button :disabled="!s.future.length || pending" @click="jump(s.past.length)">
      <Redo2 />{{ tr("重做", "Redo") }}
    </button>
    <i />
    <small>{{ tr(`最近 ${historyLimit} 步`, `Last ${historyLimit} steps`) }}</small>
  </div>
  <DialogDescription>
    {{
      tr(
        "点击操作可回到该步之前，点击灰色操作可重做到该步。",
        "Select an action to undo through it, or a dimmed action to redo through it.",
      )
    }}
  </DialogDescription>
  <div class="steps" ref="list">
    <p v-if="!steps.length">{{ tr("暂无操作历史", "No edits yet") }}</p>
    <template v-else>
      <div v-if="!s.past.length" class="cursor">
        {{ tr("当前", "Current") }}
      </div>
      <button
        v-for="(step, index) in steps"
        :key="index"
        :disabled="pending"
        :class="{ future: index >= s.past.length }"
        :aria-current="index === s.past.length - 1 ? 'step' : undefined"
        @click="jump(index)"
      >
        <small>{{ step.at }}</small>
        <span>{{ step.label }}</span>
        <i />
        <small v-if="index === s.past.length - 1" class="cursor">{{ tr("当前", "Current") }}</small>
        <Redo2 v-else-if="index >= s.past.length" :aria-label="tr('重做', 'Redo')" />
      </button>
    </template>
  </div>
</template>
<style scoped>
.steps {
  flex: 1;
  overflow: auto;
  border: 1px solid var(--edge);
  border-radius: 5px;
  background: #101217;
}
.steps p {
  text-align: center;
  padding: 36px 0;
}
.steps button {
  justify-content: flex-start;
  gap: 12px;
  width: 100%;
  text-align: left;
  border: 0;
  border-radius: 0;
  padding: 7px 10px;
  font-variant-numeric: tabular-nums;
}
.steps button:not(:hover) {
  background: transparent;
}
.steps span {
  white-space: normal;
  overflow-wrap: anywhere;
}
.steps .future:not(:hover) {
  color: #969fb1;
}
.steps [aria-current="step"]:not(:hover),
div.cursor {
  background: #1c2c48;
}
.cursor {
  color: #91bbff;
}
div.cursor {
  padding: 7px 10px;
  text-align: right;
}
</style>
