import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import type { ImportState, PinProfile } from "../types/project.ts";
import { collectPendingParts, profilePart, type PendingLogicalPin, type PendingPart } from "../features/import/multisim/pending.ts";
import { loadProfileLibrary } from "../features/import/multisim/library.ts";
import { identityKey, isSharedPowerPinName } from "../features/import/multisim/profile.ts";
import { suggestPinCountFromPackage } from "../features/import/pinCount.ts";
import { buildProfile, isDraftValid } from "../features/import/multisim/profileBuilder.ts";
import { clearPinDraft, loadPinDraft, savePinDraft, type PinDraftManualRow } from "../features/import/multisim/draftStore.ts";
import { useDialogDrag } from "./useDialogDrag.ts";

interface PinProfilesDialogProps {
  importState: ImportState;
  projectId: string;
  /** Identity key of an already stored profile to edit alongside pending parts. */
  focusKey?: string;
  onSave: (profile: PinProfile) => void;
  onClose: () => void;
}

interface Draft {
  pinCount: string;
  mapping: Record<string, string>;
  bindings: Record<string, string>;
  manual: PinDraftManualRow[];
}

/**
 * One screen for every part the importer could not resolve. Pin count, logical
 * pin placement and spare-pin net binding are edited together; saving teaches
 * the part once and every instance of the same value/package reuses it.
 */
export function PinProfilesDialog({ importState, projectId, focusKey, onSave, onClose }: PinProfilesDialogProps) {
  const pending = useMemo(() => {
    const parts = collectPendingParts(importState);
    const focused = focusKey ? profilePart(importState, focusKey) : undefined;
    return focused && !parts.some((part) => part.key === focused.key) ? [...parts, focused] : parts;
  }, [importState, focusKey]);
  const [remaining, setRemaining] = useState(() => pending.map((part) => part.key));
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => Object.fromEntries(
    pending.map((part) => [part.key, seedDraft(part, projectId)])
  ));
  const drag = useDialogDrag();

  useEffect(() => {
    for (const [key, draft] of Object.entries(drafts)) {
      if (remaining.includes(key)) savePinDraft(projectId, key, draft);
    }
  }, [drafts, remaining, projectId]);

  const parts = pending.filter((part) => remaining.includes(part.key));

  function updateDraft(key: string, patch: Partial<Draft>) {
    setDrafts((current) => ({ ...current, [key]: { ...current[key], ...patch } }));
  }

  function dismiss(key: string) {
    const next = remaining.filter((item) => item !== key);
    setRemaining(next);
    if (next.length === 0) onClose();
  }

  function save(part: PendingPart) {
    const draft = drafts[part.key];
    if (!draft || !isCardValid(part, draft)) return;
    const pinCount = Number(draft.pinCount);
    const mappings = part.logicalPins.flatMap((pin) => {
      const physical = Number(draft.mapping[mappingKey(pin)]);
      return Number.isInteger(physical) ? [{ unit: pin.unit, logical: pin.logical, physical, shared: pin.shared }] : [];
    });
    // 手填的行：网表报告里没有的脚，用户自己写「脚名 + 脚号」
    for (const row of draft.manual) {
      const name = row.name.trim();
      const physical = Number(row.physical);
      if (!name || !Number.isInteger(physical)) continue;
      const parsed = parseManualName(name);
      mappings.push({ unit: parsed.unit, logical: parsed.logical, physical, shared: parsed.shared });
    }
    const mapped = new Set(mappings.map((mapping) => mapping.physical));
    const bindings = Array.from({ length: pinCount }, (_, index) => index + 1)
      .filter((physical) => !mapped.has(physical))
      .flatMap((physical) => {
        const net = draft.bindings[physical];
        return net ? [{ physical, net }] : [];
      });

    onSave(buildProfile(
      { value: part.value, package: part.packageName, category: part.category },
      { pinCount, mappings, bindings }
    ));
    clearPinDraft(projectId, part.key);
    dismiss(part.key);
  }

  return (
    <div className="dialog-backdrop" role="presentation">
      <section
        className="dialog pin-workbench"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pin-workbench-title"
        ref={drag.ref}
        style={{ transform: `translate3d(${drag.offset.x}px, ${drag.offset.y}px, 0)` }}
      >
        <div
          className="dialog-header draggable"
          onPointerDown={drag.onPointerDown}
          onPointerMove={drag.onPointerMove}
          onPointerUp={drag.onPointerUp}
          onPointerCancel={drag.onPointerCancel}
        >
          <h2 id="pin-workbench-title">Multisim parts</h2>
          <button className="icon-button" type="button" onClick={onClose} title="Close">
            <X size={18} />
          </button>
        </div>
        <div className="pin-workbench-body">
          {parts.map((part) => {
            const draft = drafts[part.key];
            const valid = isCardValid(part, draft);
            const pinCount = Number(draft.pinCount);
            const mapped = new Set(
              [
                ...part.logicalPins.map((pin) => Number(draft.mapping[mappingKey(pin)])),
                // 手填格里已经写了脚号（哪怕还没写名字）也算占了这个脚
                ...draft.manual.map((row) => Number(row.physical))
              ].filter((value) => Number.isInteger(value))
            );
            const spare = Number.isInteger(pinCount) && pinCount > 0
              ? Array.from({ length: pinCount }, (_, index) => index + 1).filter((physical) => !mapped.has(physical))
              : [];
            // 手填格子 = 总脚数 - 报告里已有的脚数，一行不多一行不少
            const blankCount = Math.max(0, (Number.isInteger(pinCount) ? pinCount : 0) - part.logicalPins.length);
            const blankRows = Array.from(
              { length: blankCount },
              (_, index) => draft.manual[index] ?? { name: "", physical: "" }
            );

            return (
              <article className="pin-card" key={part.key}>
                <header className="pin-card-header">
                  <strong>{part.value}</strong>
                  <span>{part.packageName || "-"}</span>
                  <small>{part.refs.join(", ")}</small>
                </header>

                <div className="pin-card-grid">
                  <label className="pin-count">
                    <span>Pin count</span>
                    <input
                      type="number"
                      min={2}
                      max={256}
                      value={draft.pinCount}
                      onChange={(event) => updateDraft(part.key, { pinCount: event.target.value })}
                    />
                  </label>

                  <div className="pin-map">
                    {part.logicalPins.map((pin) => (
                      <div className="pin-map-row is-manual" key={mappingKey(pin)}>
                        <input className="pin-manual-name" type="text" value={pinLabel(pin)} readOnly tabIndex={-1} />
                        <input
                          className="pin-manual-name pin-manual-physical"
                          type="number"
                          min={1}
                          max={pinCount || undefined}
                          value={draft.mapping[mappingKey(pin)] ?? ""}
                          onChange={(event) => updateDraft(part.key, {
                            mapping: { ...draft.mapping, [mappingKey(pin)]: event.target.value }
                          })}
                        />
                      </div>
                    ))}

                    {blankRows.map((row, index) => (
                      <div className="pin-map-row is-manual" key={`manual-${index}`}>
                        <input
                          className="pin-manual-name"
                          type="text"
                          placeholder="脚名"
                          value={row.name}
                          onChange={(event) => updateDraft(part.key, {
                            manual: blankRows.map((item, itemIndex) =>
                              itemIndex === index ? { ...item, name: event.target.value } : item)
                          })}
                        />
                        <input
                          className="pin-manual-name pin-manual-physical"
                          type="number"
                          min={1}
                          max={pinCount || undefined}
                          placeholder="脚号"
                          value={row.physical}
                          onChange={(event) => updateDraft(part.key, {
                            manual: blankRows.map((item, itemIndex) =>
                              itemIndex === index ? { ...item, physical: event.target.value } : item)
                          })}
                        />
                      </div>
                    ))}
                  </div>
                </div>

                {spare.length > 0 && (
                  <div className="pin-spare">
                    {spare.map((physical) => (
                      <label className="pin-spare-row" key={physical}>
                        <span>{physical}</span>
                        <select
                          value={draft.bindings[physical] ?? ""}
                          onChange={(event) => updateDraft(part.key, {
                            bindings: { ...draft.bindings, [physical]: event.target.value }
                          })}
                        >
                          <option value="">-</option>
                          {importState.nets.map((net) => (
                            <option value={net.name} key={net.name}>{net.name}</option>
                          ))}
                        </select>
                      </label>
                    ))}
                  </div>
                )}

                <footer className="pin-card-actions">
                  <button className="tool-button" type="button" onClick={() => dismiss(part.key)}>
                    Skip
                  </button>
                  <button className="tool-button primary" type="button" disabled={!valid} onClick={() => save(part)}>
                    Save
                  </button>
                </footer>
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function seedDraft(part: PendingPart, projectId: string): Draft {
  const draft = loadPinDraft(projectId, part.key);
  if (draft) {
    return {
      pinCount: draft.pinCount,
      mapping: Object.fromEntries(
        part.logicalPins.map((pin) => [mappingKey(pin), draft.mapping[mappingKey(pin)] ?? ""])
      ),
      bindings: draft.bindings,
      manual: draft.manual ?? []
    };
  }

  const stored = part.profile ?? loadProfileLibrary().find((profile) =>
    identityKey(profile.identity) === identityKey({ value: part.value, package: part.packageName })
  );
  const pinCount = stored?.pinCount ?? part.pinCount ?? suggestPinCountFromPackage(part.packageName);
  const mapping: Record<string, string> = {};
  const bindings: Record<string, string> = {};

  for (const pin of part.logicalPins) {
    const binding = stored?.pins.find((item) =>
      item.logical !== undefined &&
      item.logical.toUpperCase() === pin.logical.toUpperCase() &&
      (pin.shared
        ? item.shared === true || !item.unit
        : (item.unit ?? "").toUpperCase() === (pin.unit ?? "").toUpperCase())
    );
    mapping[mappingKey(pin)] = binding ? String(binding.physical) : "";
  }

  for (const storedPin of stored?.pins ?? []) {
    if (storedPin.connection === "bound" && storedPin.net) {
      bindings[storedPin.physical] = storedPin.net;
    }
  }

  // 手填行数量固定为「总脚数 - 报告脚数」：已有 profile 里的名字先回填，其余留空
  const totalPins = Number(pinCount) || 0;
  const blankCount = Math.max(0, totalPins - part.logicalPins.length);
  const usedPhysical = new Set(
    Object.values(mapping).map(Number).filter((value) => Number.isInteger(value))
  );
  const manual: PinDraftManualRow[] = [];
  for (const storedPin of stored?.pins ?? []) {
    if (manual.length >= blankCount) break;
    if (!storedPin.logical || usedPhysical.has(storedPin.physical)) continue;
    manual.push({
      name: storedPin.unit ? `${storedPin.unit}:${storedPin.logical}` : storedPin.logical,
      physical: String(storedPin.physical)
    });
  }
  while (manual.length < blankCount) {
    manual.push({ name: "", physical: "" });
  }

  return { pinCount: pinCount ? String(pinCount) : "", mapping, bindings, manual };
}

function isCardValid(part: PendingPart, draft: Draft | undefined) {
  if (!draft) return false;
  const pinCount = Number(draft.pinCount);
  if (!Number.isInteger(pinCount)) return false;

  const mappings = part.logicalPins.map((pin) => ({
    unit: pin.shared ? undefined : pin.unit,
    logical: pin.logical,
    physical: Number(draft.mapping[mappingKey(pin)]),
    shared: pin.shared
  }));
  if (mappings.some((mapping) => !Number.isInteger(mapping.physical) || mapping.physical < 1)) {
    return false;
  }

  // 手填行：有名字就必须有脚号；只填脚号、没填名字的行会被忽略（只用来占位）
  const manualRows = draft.manual.filter((row) => row.name.trim());
  const manualMappings = manualRows.map((row) => {
    const name = row.name.trim();
    const physical = Number(row.physical);
    const parsed = parseManualName(name);
    return { ...parsed, physical };
  });
  if (manualMappings.some((mapping) =>
    !mapping.logical ||
    !Number.isInteger(mapping.physical) ||
    mapping.physical < 1 ||
    mapping.physical > pinCount
  )) {
    return false;
  }

  const allMappings = [...mappings, ...manualMappings];
  const physicalSet = new Set(allMappings.map((mapping) => mapping.physical));
  if (physicalSet.size !== allMappings.length) return false;

  // 同一个脚名不能指到两个物理脚上
  const nameSet = new Set(allMappings.map((mapping) => `${(mapping.unit ?? "").toUpperCase()}|${mapping.logical.toUpperCase()}`));
  if (nameSet.size !== allMappings.length) return false;

  const bindings = Object.entries(draft.bindings)
    .filter(([, net]) => Boolean(net))
    .map(([physical, net]) => ({ physical: Number(physical), net }));

  return isDraftValid({ pinCount, mappings: allMappings, bindings });
}

/** 手填的脚名支持 "A:OUT1" 这种单位前缀；VCC/GND 这类自动视作共享电源脚 */
function parseManualName(raw: string): { logical: string; unit?: string; shared?: boolean } {
  const text = raw.trim();
  const match = /^([^:]+):(.+)$/.exec(text);
  if (match) {
    return { unit: match[1].trim(), logical: match[2].trim() };
  }
  return { logical: text, shared: isSharedPowerPinName(text) || undefined };
}

function mappingKey(pin: PendingLogicalPin) {
  return `${pin.shared ? "" : pin.unit ?? ""}|${pin.logical}`;
}

function pinLabel(pin: PendingLogicalPin) {
  return pin.shared || !pin.unit ? pin.logical : `${pin.unit}:${pin.logical}`;
}
