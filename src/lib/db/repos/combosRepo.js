import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

function rowToCombo(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    models: parseJson(row.models, []),
    sortOrder: Number(row.sortOrder) || 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function getCombos() {
  const db = await getAdapter();
  // AZOX: user order first; ties (never reordered) keep creation order.
  const rows = db.all(`SELECT * FROM combos ORDER BY sortOrder ASC, createdAt ASC, name ASC`);
  return rows.map(rowToCombo);
}

export async function getComboById(id) {
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM combos WHERE id = ?`, [id]);
  return rowToCombo(row);
}

export async function getComboByName(name) {
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM combos WHERE name = ?`, [name]);
  return rowToCombo(row);
}

export async function createCombo(data) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const combo = {
    id: uuidv4(),
    name: data.name,
    kind: data.kind || null,
    models: data.models || [],
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
  };
  db.transaction(() => {
    // AZOX: a new combo goes to the end of the user-defined order.
    const max = db.get(`SELECT MAX(sortOrder) AS m FROM combos`);
    combo.sortOrder = (Number(max?.m) || 0) + 1;
    db.run(
      `INSERT INTO combos(id, name, kind, models, sortOrder, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?, ?)`,
      [combo.id, combo.name, combo.kind, stringifyJson(combo.models), combo.sortOrder, combo.createdAt, combo.updatedAt]
    );
  });
  return combo;
}

export async function updateCombo(id, data) {
  const db = await getAdapter();
  let result = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM combos WHERE id = ?`, [id]);
    if (!row) return;
    const merged = { ...rowToCombo(row), ...data, updatedAt: new Date().toISOString() };
    db.run(
      `UPDATE combos SET name = ?, kind = ?, models = ?, updatedAt = ? WHERE id = ?`,
      [merged.name, merged.kind, stringifyJson(merged.models || []), merged.updatedAt, id]
    );
    result = merged;
  });
  return result;
}

export async function deleteCombo(id) {
  const db = await getAdapter();
  const res = db.run(`DELETE FROM combos WHERE id = ?`, [id]);
  return (res?.changes ?? 0) > 0;
}

// AZOX: reorder combos (OmniRoute-style). `comboIds` is the new order for a subset
// of combos (e.g. the LLM combos the dashboard shows); those combos are permuted
// within the list slots they already occupy, so combos outside the subset (web
// search/fetch combos) keep their positions. The whole list is then renumbered
// 1..n in one transaction. Throws ComboReorderError for unknown or duplicate ids.
export class ComboReorderError extends Error {}

export async function reorderCombos(comboIds) {
  if (!Array.isArray(comboIds) || comboIds.length === 0) throw new ComboReorderError("comboIds must be a non-empty array");
  if (comboIds.some((id) => typeof id !== "string" || !id)) throw new ComboReorderError("comboIds must be strings");
  if (new Set(comboIds).size !== comboIds.length) throw new ComboReorderError("comboIds must be unique");
  const db = await getAdapter();
  let result = null;
  db.transaction(() => {
    const rows = db.all(`SELECT id FROM combos ORDER BY sortOrder ASC, createdAt ASC, name ASC`);
    const current = rows.map((r) => r.id);
    const known = new Set(current);
    const unknown = comboIds.filter((id) => !known.has(id));
    if (unknown.length) throw new ComboReorderError(`Unknown combo id(s): ${unknown.slice(0, 5).join(", ")}`);
    const subset = new Set(comboIds);
    const next = [];
    let k = 0;
    for (const id of current) next.push(subset.has(id) ? comboIds[k++] : id);
    next.forEach((id, i) => db.run(`UPDATE combos SET sortOrder = ? WHERE id = ?`, [i + 1, id]));
    result = next;
  });
  return result;
}
