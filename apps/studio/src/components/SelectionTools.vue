<script setup lang="ts">
import { ref, computed } from "vue";
import { edit, selection, state } from "../stores/studio";
import { stretch } from "../stores/clips";
import { tr } from "../stores/preferences";
const percent = ref(100);
const locked = computed(() => selection.value.some((c) => c.locked));
function batchTarget(target: string) {
  if (!target || locked.value) return;
  for (const c of selection.value) c.target = target;
  return edit(true, tr("批量修改作用区", "Batch retarget"));
}
</script>
<template>
  <template v-if="selection.length > 1">
    <h3>{{ tr("多选片段", "Selected clips") }} · {{ selection.length }}</h3>
    <small v-if="locked">{{ tr("选择中含锁定片段", "Selection includes locked clips") }}</small>
    <select
      :disabled="locked"
      @change="
        batchTarget(($event.target as HTMLSelectElement).value);
        ($event.target as HTMLSelectElement).value = '';
      "
    >
      <option value="">{{ tr("批量更改作用区…", "Batch retarget…") }}</option>
      <option value="all">{{ tr("全场", "All") }}</option>
      <option v-for="g in state.p!.groups.filter((g) => g.id !== 'all')" :key="g.id" :value="g.id">
        {{ g.name }}
      </option>
      <option
        v-for="f in state.p!.fixtures.filter((f) => !state.p!.groups.some((g) => g.id === f.id))"
        :key="f.id"
        :value="f.id"
      >
        {{ f.name }}
      </option>
    </select>
  </template>
  <div class="row stretch">
    <label
      >{{ tr("时长 %", "Length %")
      }}<input v-model.number="percent" :disabled="locked" type="number" min="1" step="1"
    /></label>
    <button
      :disabled="locked || !(percent > 0) || percent === 100"
      @click="stretch(percent / 100).then(() => (percent = 100))"
    >
      {{ tr("伸缩选中", "Stretch") }}
    </button>
  </div>
</template>
<style scoped>
.stretch {
  border-top: 1px solid var(--edge);
  padding-top: 8px;
  gap: 8px;
}
.stretch label {
  flex: 1;
  min-width: 0;
  font-size: 12px;
}
.stretch input {
  max-width: 90px;
}
.stretch button {
  font-size: 12px;
  padding: 3px 8px;
}
</style>
