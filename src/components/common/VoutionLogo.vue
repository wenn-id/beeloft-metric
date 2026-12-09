<template>
  <svg
    v-if="variant === 'icon'"
    class="bm-voution-logo bm-voution-logo--icon"
    :style="svgStyle"
    viewBox="0 0 64 64"
    fill="none"
    :role="decorative ? undefined : 'img'"
    :aria-label="decorative ? undefined : label"
    :aria-hidden="decorative ? 'true' : undefined"
  >
    <rect width="64" height="64" rx="16" fill="#0B0C10" />
    <rect x="10.00" y="20.88" width="7.41" height="18.06" rx="3.71" fill="#FFFFFF" />
    <rect x="19.15" y="27.83" width="7.41" height="16.44" rx="3.71" fill="#FFFFFF" />
    <rect x="28.29" y="33.62" width="7.41" height="15.98" rx="3.71" fill="#FFFFFF" />
    <rect x="37.44" y="24.13" width="7.41" height="20.15" rx="3.71" fill="#FFFFFF" />
    <rect x="46.59" y="14.40" width="7.41" height="24.55" rx="3.71" fill="#10B981" />
  </svg>

  <svg
    v-else-if="variant === 'mark'"
    class="bm-voution-logo bm-voution-logo--mark"
    :style="svgStyle"
    viewBox="0 0 190 152"
    fill="none"
    :role="decorative ? undefined : 'img'"
    :aria-label="decorative ? undefined : label"
    :aria-hidden="decorative ? 'true' : undefined"
  >
    <rect x="0.00" y="28.00" width="32.00" height="78.00" rx="16.00" fill="currentColor" />
    <rect x="39.50" y="58.00" width="32.00" height="71.00" rx="16.00" fill="currentColor" />
    <rect x="79.00" y="83.00" width="32.00" height="69.00" rx="16.00" fill="currentColor" />
    <rect x="118.50" y="42.00" width="32.00" height="87.00" rx="16.00" fill="currentColor" />
    <rect x="158.00" y="0.00" width="32.00" height="106.00" rx="16.00" fill="#10B981" />
  </svg>

  <svg
    v-else
    class="bm-voution-logo bm-voution-logo--lockup"
    :style="svgStyle"
    viewBox="0 0 752 152"
    fill="none"
    :role="decorative ? undefined : 'img'"
    :aria-label="decorative ? undefined : label"
    :aria-hidden="decorative ? 'true' : undefined"
  >
    <rect x="0.00" y="28.00" width="32.00" height="78.00" rx="16.00" fill="currentColor" />
    <rect x="39.50" y="58.00" width="32.00" height="71.00" rx="16.00" fill="currentColor" />
    <rect x="79.00" y="83.00" width="32.00" height="69.00" rx="16.00" fill="currentColor" />
    <rect x="118.50" y="42.00" width="32.00" height="87.00" rx="16.00" fill="currentColor" />
    <rect x="158.00" y="0.00" width="32.00" height="106.00" rx="16.00" fill="#10B981" />
    <g fill="currentColor" fill-rule="evenodd">
      <path d="M230.00 34.36H258.52L283.47 96.12L308.77 34.36H336.14L296.01 131.77H268.52Z" />
      <path d="M361.27 53.16C385.49 53.16 402.67 69.87 402.67 93.41C402.67 116.96 385.49 133.66 361.27 133.66C337.05 133.66 319.87 116.96 319.87 93.41C319.87 69.87 337.05 53.16 361.27 53.16ZM361.27 75.01C351.68 75.01 344.14 83.11 344.14 93.41C344.14 103.72 351.68 111.81 361.27 111.81C370.87 111.81 378.41 103.72 378.41 93.41C378.41 83.11 370.87 75.01 361.27 75.01Z" />
      <path d="M406.41 53.16H431.59V93.70C431.59 104.05 437.00 111.24 445.08 111.24C453.16 111.24 458.56 104.05 458.56 93.70V53.16H483.75V93.70C483.75 118.14 468.51 133.49 445.08 133.49C421.65 133.49 406.41 118.14 406.41 93.70Z" />
      <path d="M490.82 30.34H513.93V51.61H550.16C571.72 51.61 585.35 65.81 585.35 87.09V131.77H560.39V88.53C560.39 78.64 553.90 72.89 543.84 72.89H514.51V96.00C514.51 105.49 520.55 110.66 529.75 110.66C534.35 110.66 538.37 110.15 541.82 109.51V131.54C537.51 132.51 532.62 133.03 526.87 133.03C505.02 133.03 490.82 118.72 490.82 97.44Z" />
      <path d="M628.93 52.76C652.65 52.76 669.47 69.51 669.47 93.13C669.47 116.74 652.65 133.49 628.93 133.49C605.22 133.49 588.40 116.74 588.40 93.13C588.40 69.51 605.22 52.76 628.93 52.76ZM628.93 74.73C619.60 74.73 612.26 82.82 612.26 93.13C612.26 103.43 619.60 111.53 628.93 111.53C638.27 111.53 645.61 103.43 645.61 93.13C645.61 82.82 638.27 74.73 628.93 74.73Z" />
      <path d="M673.09 131.77V91.40C673.09 67.25 687.87 52.19 710.58 52.19C733.30 52.19 748.07 67.25 748.07 91.40V131.77H722.66V91.40C722.66 81.34 717.48 75.76 709.87 75.76C702.25 75.76 697.07 81.34 697.07 91.40V131.77Z" />
    </g>
    <circle cx="572.70" cy="34.48" r="12.48" fill="#10B981" />
  </svg>
</template>

<script setup lang="ts">
import { computed } from 'vue';

const props = withDefaults(
  defineProps<{
    variant?: 'lockup' | 'mark' | 'icon';
    height?: number | string;
    label?: string;
    decorative?: boolean;
  }>(),
  {
    variant: 'lockup',
    height: 24,
    label: 'Voution',
    decorative: false
  }
);

const svgStyle = computed(() => {
  const h = typeof props.height === 'number' ? `${props.height}px` : props.height;
  return { height: h, width: 'auto' };
});
</script>

<style scoped>
.bm-voution-logo {
  display: block;
  flex-shrink: 0;
  color: inherit;
}
</style>
