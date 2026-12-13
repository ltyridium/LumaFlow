<script setup lang="ts">
import { computed, ref } from "vue";
import { DialogDescription } from "reka-ui";
import { CircleAlert, Info, Search, TriangleAlert } from "lucide-vue-next";
import { tr } from "../stores/preferences";
import { logLimit, state as s, type LogLevel } from "../stores/studio";
import { explain } from "../stores/validation";
import CopyTextButton from "./CopyTextButton.vue";

const levels = {
  info: { label: tr("信息", "Info"), icon: Info },
  warning: { label: tr("警告", "Warning"), icon: TriangleAlert },
  error: { label: tr("错误", "Error"), icon: CircleAlert },
};
const filters = ["all", "warning", "error"] as const;
const filter = ref<(typeof filters)[number]>("all");
const query = ref("");
const counts = computed(() => ({
  all: s.log.length,
  warning: s.log.filter((entry) => entry.level === "warning").length,
  error: s.log.filter((entry) => entry.level === "error").length,
}));
function message(text: string, level: LogLevel) {
  const label = level === "info" ? text : explain(text);
  return label === text ? text : label + "\n" + text;
}
const visible = computed(() => {
  const search = query.value.trim().toLowerCase();
  return s.log
    .filter(({ level }) => filter.value === "all" || level === filter.value)
    .map(({ time, text, level }) => ({
      time,
      level,
      text: message(text, level),
    }))
    .filter(
      ({ time, text }) => !search || time.includes(search) || text.toLowerCase().includes(search),
    );
});
const logText = computed(() =>
  visible.value
    .map(({ time, level, text }) => [time, levels[level].label, text].join("\t"))
    .join("\n"),
);
</script>
<template>
  <div class="row log-tools">
    <div class="tabs" role="group" :aria-label="tr('按级别筛选', 'Filter by level')">
      <button
        v-for="level in filters"
        :key="level"
        :aria-pressed="filter === level"
        :class="{ active: filter === level }"
        @click="filter = level"
      >
        {{ level === "all" ? tr("全部", "All") : levels[level].label }}
        <span :class="counts[level] ? level : ''">{{ counts[level] }}</span>
      </button>
    </div>
    <div class="search">
      <Search aria-hidden="true" />
      <input
        type="search"
        v-model="query"
        :placeholder="tr('搜索消息或时间', 'Search messages or time')"
        :aria-label="tr('搜索日志', 'Search log')"
      />
    </div>
  </div>
  <div class="entries" tabindex="0">
    <table>
      <thead>
        <tr>
          <th>{{ tr("时间", "Time") }}</th>
          <th>{{ tr("级别", "Level") }}</th>
          <th>{{ tr("消息", "Message") }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(entry, index) in visible" :key="index">
          <td>{{ entry.time }}</td>
          <td>
            <span class="row" :class="entry.level">
              <component :is="levels[entry.level].icon" aria-hidden="true" />
              {{ levels[entry.level].label }}
            </span>
          </td>
          <td>{{ entry.text }}</td>
        </tr>
      </tbody>
    </table>
    <div class="empty" v-if="!visible.length">
      {{
        s.log.length
          ? tr("没有符合条件的记录", "No matching events")
          : tr("暂无运行记录", "No events yet")
      }}
      <button
        v-if="s.log.length"
        @click="
          query = '';
          filter = 'all';
        "
      >
        {{ tr("重置筛选", "Reset filters") }}
      </button>
    </div>
  </div>
  <div class="row log-tools">
    <DialogDescription>
      {{ tr(`本次运行最多保留 ${logLimit} 条记录`, `Last ${logLimit} events in this session`) }}
    </DialogDescription>
    <i />
    <CopyTextButton
      :text="logText"
      :label="tr(`复制 ${visible.length} 条记录`, `Copy events (${visible.length})`)"
    />
  </div>
</template>
<style scoped>
.log-tools {
  flex-wrap: wrap;
  gap: 12px;
}
.tabs button {
  gap: 6px;
  padding: 3px 11px;
}
.tabs span {
  font-variant-numeric: tabular-nums;
  font-size: 12px;
}
.search {
  flex: 1;
  min-width: 165px;
  position: relative;
}
.search svg {
  position: absolute;
  left: 9px;
  top: 8px;
  color: #969fb1;
  pointer-events: none;
}
.search input {
  width: 100%;
  min-height: 32px;
  padding-left: 32px;
}
.entries {
  overflow: auto;
  flex: 1;
  min-height: 95px;
  border: 1px solid var(--edge);
  border-radius: 5px;
  background: #101217;
  user-select: text;
}
table {
  width: 100%;
  text-align: left;
  border-spacing: 0;
}
th,
td {
  border-bottom: 1px solid #252b37;
  padding: 7px 12px;
  vertical-align: top;
}
th {
  position: sticky;
  top: 0;
  font-size: 12px;
  font-weight: 500;
  background: var(--raised);
  color: #b2bfd4;
}
th:not(:last-child) {
  width: 1%;
}
td:first-child {
  font-variant-numeric: tabular-nums;
  color: #aab3c3;
}
td:last-child {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
tr:hover td {
  background: #1b2130;
}
td .row {
  gap: 5px;
  white-space: nowrap;
}
td svg {
  width: 14px;
  height: 14px;
}
.info {
  color: #96bdff;
}
.warning {
  color: #ffca79;
}
.error {
  color: #ff9393;
}
.empty {
  display: grid;
  justify-items: center;
  gap: 10px;
  color: #aab3c3;
  padding: 36px 0;
}
p {
  font-size: 12px;
}
</style>
