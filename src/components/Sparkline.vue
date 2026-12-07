<script setup lang="ts">
import { computed } from 'vue'

/** 轻量趋势折线图：纯 SVG，不引入图表库；颜色跟随 currentColor */
const props = withDefaults(defineProps<{ values: number[]; width?: number; height?: number }>(), {
  width: 120,
  height: 30
})

const points = computed(() => {
  const vals = props.values
  if (vals.length < 2) return ''
  let min = Math.min(...vals)
  let max = Math.max(...vals)
  // 一条直线时给上下各留 1 的余量，避免除零
  if (min === max) {
    min -= 1
    max += 1
  }
  const step = props.width / (vals.length - 1)
  return vals
    .map((v, i) => {
      const x = i * step
      const y = props.height - 2 - ((v - min) / (max - min)) * (props.height - 4)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
})

const areaPoints = computed(() =>
  points.value ? `0,${props.height} ${points.value} ${props.width},${props.height}` : ''
)
</script>

<template>
  <svg
    class="sparkline"
    :viewBox="`0 0 ${width} ${height}`"
    :width="width"
    :height="height"
    preserveAspectRatio="none"
  >
    <polygon :points="areaPoints" class="sparkline-area" />
    <polyline :points="points" class="sparkline-line" />
  </svg>
</template>
