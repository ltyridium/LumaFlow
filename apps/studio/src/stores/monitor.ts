import { computed, ref, watch } from "vue";
import { state, video } from "./studio";

// The media element, not the extension, tells us whether an MP4 has a picture.
// Keep the user's preferred video layout intact while showing an audio track.
export const audioOnly = ref(false);
export const activeMonitor = computed(() => (audioOnly.value ? "舞台" : state.monitor));
export const showLabels = ref(true);
export const videoMuted = ref(false);
export const channels = computed(() =>
  Array.from(
    { length: 10 },
    (_, ch) => state.p?.fixtures.filter((f) => f.legacy_channel === ch) ?? [],
  ),
);
export const soloFixture = computed(() => {
  const fixtures = state.p?.fixtures;
  return fixtures?.length === 1 && fixtures[0].legacy_channel != null ? fixtures[0] : undefined;
});
export const hasChannels = computed(
  () => !state.layout && channels.value.some((group) => group.length > 0),
);
// Use automatic visibility until the user makes a choice in View → Monitor.
const showChannels = ref<boolean>();
export const channelStrip = computed({
  get: () =>
    showChannels.value ??
    (!!soloFixture.value ||
      channels.value.every((group) => group.length > 0) ||
      !!state.p?.tracks.some((track) => track.legacy)),
  set: (visible: boolean) => {
    showChannels.value = visible;
  },
});

watch(
  () => state.layout,
  (layout) => {
    if (!layout) state.fixtures = [];
  },
  { flush: "sync" },
);
watch(
  [() => !!video.value, () => state.media],
  () => {
    audioOnly.value = false;
  },
  { flush: "sync" },
);
