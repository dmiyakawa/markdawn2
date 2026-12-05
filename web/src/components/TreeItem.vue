<script setup lang="ts">
// サイドバーの木の1項目(子も再帰的に描く)
import { computed, ref } from 'vue'
import type { TreeNode, DropPlace } from '../tree'

const props = defineProps<{
  node: TreeNode
  depth: number
  currentId: number | null
  expanded: Set<number>
  /** ドラッグ中のページ。親が持つ */
  draggingId: number | null
}>()
const emit = defineEmits<{
  toggle: [id: number]
  addChild: [parentId: number]
  dragStart: [id: number]
  dragEnd: []
  drop: [targetId: number, place: DropPlace]
}>()

const id = computed(() => props.node.page.id)
const hasChildren = computed(() => props.node.children.length > 0)
const isOpen = computed(() => props.expanded.has(id.value))
const dropPlace = ref<DropPlace | null>(null)

function placeFromEvent(e: DragEvent): DropPlace {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const y = (e.clientY - rect.top) / rect.height
  return y < 0.25 ? 'before' : y > 0.75 ? 'after' : 'inside'
}

function onDragStart(e: DragEvent) {
  e.dataTransfer?.setData('text/plain', String(id.value))
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
  emit('dragStart', id.value)
}

function onDragOver(e: DragEvent) {
  if (props.draggingId === null || props.draggingId === id.value) return
  e.preventDefault()
  dropPlace.value = placeFromEvent(e)
}

function onDrop(e: DragEvent) {
  if (props.draggingId === null) return
  e.preventDefault()
  const place = placeFromEvent(e)
  dropPlace.value = null
  emit('drop', id.value, place)
}
</script>

<template>
  <li class="tree-item" role="treeitem" :aria-expanded="hasChildren ? isOpen : undefined" :aria-selected="currentId === id">
    <div
      class="tree-row"
      :class="{ current: currentId === id, [`drop-${dropPlace}`]: dropPlace !== null }"
      :style="{ paddingLeft: `${depth * 14 + 4}px` }"
      draggable="true"
      @dragstart="onDragStart"
      @dragend="emit('dragEnd')"
      @dragover="onDragOver"
      @dragleave="dropPlace = null"
      @drop="onDrop"
    >
      <button
        type="button"
        class="tree-toggle"
        :class="{ invisible: !hasChildren }"
        :aria-label="isOpen ? '折りたたむ' : '展開する'"
        @click="emit('toggle', id)"
      >
        {{ isOpen ? '▾' : '▸' }}
      </button>
      <a class="tree-link" :href="`#/p/${id}`" draggable="false">{{ node.page.title || '無題' }}</a>
      <button type="button" class="tree-add" title="子ページを作る" aria-label="子ページを作る" @click="emit('addChild', id)">+</button>
    </div>
    <ul v-if="hasChildren && isOpen" role="group">
      <TreeItem
        v-for="child in node.children"
        :key="child.page.id"
        :node="child"
        :depth="depth + 1"
        :current-id="currentId"
        :expanded="expanded"
        :dragging-id="draggingId"
        @toggle="(x) => emit('toggle', x)"
        @add-child="(x) => emit('addChild', x)"
        @drag-start="(x) => emit('dragStart', x)"
        @drag-end="emit('dragEnd')"
        @drop="(t, p) => emit('drop', t, p)"
      />
    </ul>
  </li>
</template>
