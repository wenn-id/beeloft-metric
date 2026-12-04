<template>
  <div class="dd-table">
    <div class="dd-head">
      <input v-model="query" type="search" class="bm-input dd-table__search" :aria-label="searchLabel" :placeholder="searchLabel" />
      <div class="dd-table__actions">
        <details v-if="initialColumns" ref="picker" class="dd-table__picker" @keydown.esc.stop="closePicker" @focusout="closeWhenLeaving">
          <summary ref="pickerTrigger">Columns</summary>
          <div class="dd-table__options" role="group" aria-label="Visible columns">
            <label v-for="column in columns.slice(1)" :key="column.key">
              <input v-model="visibleKeys" type="checkbox" :value="column.key" />
              {{ column.label }}
            </label>
          </div>
        </details>
        <BmButton variant="secondary" size="sm" :disabled="!sortedRows.length" @click="exportCsv">Download CSV</BmButton>
      </div>
    </div>

    <div v-if="pageRows.length" class="dd-table__scroll" role="region" :aria-label="label" tabindex="0">
      <table class="bm-table">
        <thead>
          <tr>
            <th
              v-for="column in activeColumns"
              :key="column.key"
              scope="col"
              :aria-sort="sortKey === column.key ? descending ? 'descending' : 'ascending' : undefined"
            >
              <button type="button" @click="sort(column.key)">
                {{ column.label }} <span aria-hidden="true">{{ sortKey === column.key ? descending ? '↓' : '↑' : '↕' }}</span>
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in pageRows" :key="rowKey(row)">
            <td v-for="(column, index) in activeColumns" :key="column.key">
              <slot v-if="index === 0" name="primary" :row="row">{{ display(column, row) }}</slot>
              <template v-else>{{ display(column, row) }}</template>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else class="dd-empty" role="status">{{ rows.length ? 'No matches for this search.' : emptyText }}</p>

    <div v-if="rows.length" class="dd-head dd-table__pages">
      <label>
        Rows per page
        <select v-model.number="pageSize" class="bm-select">
          <option v-for="size in [5, 10, 25]" :key="size" :value="size">{{ size }}</option>
        </select>
      </label>
      <div class="dd-table__actions">
        <BmButton variant="secondary" size="sm" :disabled="page <= 1" @click="page--">Previous</BmButton>
        <span role="status">{{ sortedRows.length ? page + ' / ' + pageCount : '0 results' }}</span>
        <BmButton variant="secondary" size="sm" :disabled="page >= pageCount" @click="page++">Next</BmButton>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts" generic="Row">
import { computed, ref, watch } from 'vue';
import BmButton from '@/components/common/designSystem/atoms/BmButton.vue';
import { downloadTableCsv, hasNumber, metric, type TableColumn, type TableValue } from './analytics';

const props = defineProps<{
  rows: Row[];
  columns: TableColumn<Row>[];
  rowKey: (row: Row) => string;
  searchable: (row: Row) => string;
  label: string;
  searchLabel: string;
  emptyText: string;
  filename: string;
  defaultSort: string;
  initialColumns?: string[];
  primaryCsv?: TableColumn<Row>[];
}>();

const query = ref('');
const page = ref(1);
const pageSize = ref(10);
const sortKey = ref(props.defaultSort);
const descending = ref(true);
const visibleKeys = ref(props.initialColumns?.slice() ?? props.columns.map((column) => column.key));
const picker = ref<HTMLDetailsElement | null>(null);
const pickerTrigger = ref<HTMLElement | null>(null);
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

const activeColumns = computed(() => props.columns.filter((column, index) => index === 0 || visibleKeys.value.includes(column.key)));
const sortedRows = computed(() => {
  const term = query.value.trim().toLocaleLowerCase();
  const filtered = props.rows.filter((row) => !term || props.searchable(row).toLocaleLowerCase().includes(term));
  const column = activeColumns.value.find((item) => item.key === sortKey.value) ?? activeColumns.value[0];
  return filtered.sort((a, b) => {
    const left = column.value(a);
    const right = column.value(b);
    const leftMissing = missing(left);
    const rightMissing = missing(right);
    if (leftMissing || rightMissing) return Number(leftMissing) - Number(rightMissing);
    const order = hasNumber(left) && hasNumber(right) ? left - right : collator.compare(String(left), String(right));
    return descending.value ? -order : order;
  });
});

const pageCount = computed(() => Math.max(1, Math.ceil(sortedRows.value.length / pageSize.value)));
const pageRows = computed(() => sortedRows.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value));

watch([query, pageSize], () => { page.value = 1; });
watch(pageCount, (count) => { page.value = Math.min(page.value, count); });
watch(activeColumns, (columns) => {
  if (!columns.some((column) => column.key === sortKey.value)) {
    sortKey.value = columns[0].key;
    descending.value = false;
    page.value = 1;
  }
});

function missing(value: TableValue) {
  return typeof value !== 'string' && !hasNumber(value);
}

function display(column: TableColumn<Row>, row: Row) {
  const value = column.value(row);
  if (column.display) return column.display(value);
  return typeof value === 'string' ? value : metric(value);
}

function sort(key: string) {
  descending.value = sortKey.value === key ? !descending.value : false;
  sortKey.value = key;
  page.value = 1;
}

function closePicker() {
  if (!picker.value?.open) return;
  picker.value.open = false;
  pickerTrigger.value?.focus();
}

function closeWhenLeaving(event: FocusEvent) {
  if (picker.value && !picker.value.contains(event.relatedTarget as Node | null)) picker.value.open = false;
}

function exportCsv() {
  const columns = props.primaryCsv ? [...props.primaryCsv, ...activeColumns.value.slice(1)] : activeColumns.value;
  downloadTableCsv(props.filename, [
    columns.map((column) => column.label),
    ...sortedRows.value.map((row) => columns.map((column) => column.value(row)))
  ]);
}
</script>

<style scoped>
.dd-table { display: grid; gap: var(--spacing-12); min-width: 0; }
.dd-table__search { width: min(100%, 260px); }
.dd-table__actions, .dd-table__pages label { display: flex; flex-wrap: wrap; align-items: center; gap: var(--spacing-8); }
.dd-table__pages { color: var(--bm-text-muted); font-size: 0.875rem; }
.dd-table__pages select { width: auto; }
.dd-table__scroll { overflow-x: auto; max-width: 100%; border: 1px solid var(--bm-divider); border-radius: var(--bm-radius-md); }
.dd-table__scroll :deep(th), .dd-table__scroll :deep(td) { padding: 8px 12px; }
.dd-table__scroll th { white-space: nowrap; }
.dd-table__scroll th button {
  padding: 0;
  min-height: 44px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: start;
}
.dd-table__scroll th button span { color: var(--bm-text-muted); padding-inline-start: 4px; }
.dd-table__scroll td:not(:first-child) { white-space: nowrap; }
.dd-table__picker { position: relative; }
.dd-table__picker summary {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 0 14px;
  border: 1px solid var(--bm-control-border);
  border-radius: var(--bm-radius-pill);
  color: var(--bm-text);
  background: var(--bm-elevated);
  cursor: pointer;
  font-size: 0.875rem;
}
.dd-table__picker summary::-webkit-details-marker { display: none; }
.dd-table__picker summary::after { content: '⌄'; }
.dd-table__options {
  position: absolute;
  z-index: 5;
  min-width: 182px;
  max-height: min(350px, 60dvh);
  overflow: auto;
  padding: 6px;
  border: 1px solid var(--bm-control-border);
  border-radius: var(--bm-radius-md);
  background: var(--bm-elevated);
  box-shadow: var(--bm-shadow-lift);
}
.dd-table__options label { display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 8px; cursor: pointer; }
.dd-table__options label:hover { background: var(--bm-subtle); }
.dd-table__options input { accent-color: var(--bm-accent); }

@media (max-width: 440px) {
  .dd-table__search { width: 100%; }
}
</style>
