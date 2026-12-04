<template>
  <div class="dd-table">
    <div class="dd-table__toolbar">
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
              v-for="(column, index) in activeColumns"
              :key="column.key"
              scope="col"
              :class="{ 'dd-table__num': isNumericColumn(column, index) }"
              :aria-sort="sortKey === column.key ? descending ? 'descending' : 'ascending' : undefined"
            >
              <button type="button" @click="sort(column.key)">
                {{ column.label }}
                <span aria-hidden="true">{{ sortKey === column.key ? descending ? '↓' : '↑' : '↕' }}</span>
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in pageRows" :key="rowKey(row)">
            <td
              v-for="(column, index) in activeColumns"
              :key="column.key"
              :class="{ 'dd-table__num': isNumericColumn(column, index) }"
            >
              <slot v-if="index === 0" name="primary" :row="row">{{ display(column, row) }}</slot>
              <slot v-else :name="'cell-' + column.key" :row="row" :value="column.value(row)">
                {{ display(column, row) }}
              </slot>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else class="dd-empty" role="status">{{ rows.length ? 'No matches for this search.' : emptyText }}</p>

    <div v-if="rows.length" class="dd-table__footer">
      <label class="dd-table__size">
        <span>Items per page</span>
        <select v-model.number="pageSize" class="bm-select">
          <option v-for="size in [5, 10, 25]" :key="size" :value="size">{{ size }}</option>
        </select>
      </label>
      <div class="dd-table__pager">
        <span class="dd-table__range" role="status">{{ rangeText }}</span>
        <button type="button" class="dd-table__page-btn" aria-label="Previous page" :disabled="page <= 1" @click="page--">‹</button>
        <button type="button" class="dd-table__page-btn" aria-label="Next page" :disabled="page >= pageCount" @click="page++">›</button>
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
const pageSize = ref(5);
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
const rangeText = computed(() => {
  const total = sortedRows.value.length;
  if (!total) return '0 results';
  const start = (page.value - 1) * pageSize.value + 1;
  const end = Math.min(total, page.value * pageSize.value);
  return `${start}-${end} of ${total}`;
});

function isNumericColumn(column: TableColumn<Row>, index: number) {
  if (column.align) return column.align === 'right';
  return index > 0 && column.key !== 'published' && column.key !== 'collaborator';
}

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
  descending.value = sortKey.value === key ? !descending.value : true;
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
.dd-table { display: grid; gap: 10px; min-width: 0; }
.dd-table__toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.dd-table__search {
  width: min(100%, 280px);
  min-height: 34px;
  padding: 5px 11px;
  font-size: 0.8125rem;
}
.dd-table__actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.dd-table__scroll {
  overflow-x: auto;
  max-width: 100%;
  border: 1px solid var(--bm-divider);
  border-radius: 10px;
}
.dd-table__scroll :deep(th), .dd-table__scroll :deep(td) { padding: 7px 10px; }
.dd-table__scroll th { white-space: nowrap; }
.dd-table__scroll th button {
  padding: 0;
  min-height: 28px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: inherit;
  cursor: pointer;
}
.dd-table__scroll th button span { color: var(--bm-text-muted); padding-inline-start: 3px; font-size: 0.7rem; }
.dd-table__scroll td:not(:first-child) { white-space: nowrap; }
.dd-table__scroll :deep(.dd-table__num) { text-align: end; }
.dd-table__scroll td.dd-table__num { font-weight: 550; }

.dd-table__picker { position: relative; }
.dd-table__picker summary {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 32px;
  padding: 0 11px;
  border: 1px solid var(--bm-control-border);
  border-radius: var(--bm-radius-pill);
  color: var(--bm-text);
  background: var(--bm-elevated);
  cursor: pointer;
  font-size: 0.8125rem;
  font-weight: 500;
}
.dd-table__picker summary::-webkit-details-marker { display: none; }
.dd-table__picker summary::after { content: '⌄'; font-size: 0.75rem; }
.dd-table__options {
  position: absolute;
  right: 0;
  top: calc(100% + 4px);
  z-index: 6;
  min-width: 180px;
  max-height: min(300px, 55dvh);
  overflow: auto;
  padding: 6px;
  border: 1px solid var(--bm-control-border);
  border-radius: 10px;
  background: var(--bm-elevated);
  box-shadow: var(--bm-shadow-lift);
}
.dd-table__options label {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 0.8125rem;
  cursor: pointer;
}
.dd-table__options label:hover { background: var(--bm-subtle); }
.dd-table__options input { accent-color: var(--bm-accent); }

.dd-table__footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 8px 16px;
  color: var(--bm-text-muted);
  font-size: 0.75rem;
}
.dd-table__size { display: inline-flex; align-items: center; gap: 6px; }
.dd-table__size select {
  width: auto;
  min-height: 30px;
  padding: 2px 8px;
  font-size: 0.75rem;
}
.dd-table__pager { display: inline-flex; align-items: center; gap: 6px; }
.dd-table__range { min-width: 68px; text-align: end; }
.dd-table__page-btn {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: 1px solid var(--bm-control-border);
  border-radius: 50%;
  background: var(--bm-elevated);
  color: var(--bm-text);
  font-size: 1rem;
  line-height: 1;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.dd-table__page-btn:hover:not(:disabled) { background: var(--bm-subtle); }
.dd-table__page-btn:disabled { opacity: 0.4; cursor: default; }

@media (max-width: 480px) {
  .dd-table__search { width: 100%; }
  .dd-table__footer { justify-content: space-between; }
}
</style>
