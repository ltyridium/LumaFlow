<script setup lang="ts">
import { computed } from "vue";
import { targetOptions } from "../stores/insertion";
import { tr } from "../stores/preferences";
import { state } from "../stores/studio";
import { canPair } from "../stores/validation";
import type { Effect } from "../types/luma";

const props = defineProps<{
  modelValue: string;
  placeholder?: string;
  alternate?: Extract<Effect, { type: "alternate" }>;
  second?: boolean;
}>();
const emit = defineEmits<{ "update:modelValue": [value: string] }>();
const choices = computed(() => {
  const groups = new Set(state.p?.groups.map((g) => g.id));
  const targets = targetOptions.value.filter((t) => t.id !== "all");
  return [
    { label: tr("分组", "Groups"), items: targets.filter((t) => groups.has(t.id)), group: true },
    {
      label: tr("单灯", "Fixtures"),
      items: targets.filter((t) => !groups.has(t.id)),
      group: false,
    },
  ].filter((section) => section.items.length);
});
function conflicts(id: string) {
  const alt = props.alternate;
  return !!alt && !(props.second ? canPair(alt.group_a, id) : canPair(id, alt.group_b));
}
function choose(select: HTMLSelectElement) {
  if (select.selectedOptions[0]?.disabled || conflicts(select.value)) {
    select.value = props.modelValue;
    return;
  }
  emit("update:modelValue", select.value);
}
</script>
<template>
  <select :value="modelValue" @change="choose($event.target as HTMLSelectElement)">
    <option v-if="placeholder" value="" disabled>{{ placeholder }}</option>
    <option v-if="second" value="">{{ tr("仅 A 组轮换两色", "Cycle colors on A only") }}</option>
    <option v-else value="all" :disabled="conflicts('all')">
      {{ tr("全场", "All") }}{{ conflicts("all") ? tr(" · 灯具重叠", " · Overlap") : "" }}
    </option>
    <optgroup v-for="section in choices" :key="section.label" :label="section.label">
      <option v-for="t in section.items" :key="t.id" :value="t.id" :disabled="conflicts(t.id)">
        {{ t.name
        }}{{
          section.group
            ? tr(
                ` (${t.ids.length} 灯)`,
                ` (${t.ids.length} ${t.ids.length === 1 ? "light" : "lights"})`,
              )
            : ""
        }}{{ conflicts(t.id) ? tr(" · 灯具重叠", " · Overlap") : "" }}
      </option>
    </optgroup>
  </select>
</template>
