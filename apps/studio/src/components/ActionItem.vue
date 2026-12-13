<script setup lang="ts">
import { MenubarItem } from "reka-ui";
import { labels, run, disabled } from "../actions";
import { prefs, type Action } from "../stores/preferences";
defineProps<{ id: Action }>();
</script>
<template>
  <MenubarItem :disabled="disabled(id)" @select="run(id)">
    {{ labels[id] }}<small>{{ prefs.keys[id] }}</small>
  </MenubarItem>
</template>
