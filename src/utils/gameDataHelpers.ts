import type { KanbanColumn } from '../types/ipc';

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export type JsonObject = { [key: string]: JsonValue };

export type FieldValueType = 'number' | 'string' | 'boolean' | 'string_array' | 'array' | 'object';

export type ColumnKind = 'number' | 'boolean' | 'string' | 'enum' | 'string_array' | 'complex';

export interface InferredColumn {
  key: string;
  kind: ColumnKind;
  options?: string[];
  isCoreIdentity: boolean;
}

const IDENTITY_PRIORITY_KEYS = ['name', 'title', 'id', 'role', 'type', 'category'];
const KNOWN_ENUM_OPTIONS: Record<string, string[]> = {
  role: ['player', 'enemy', 'boss', 'relic', 'npc', 'item', 'weapon', 'skill'],
  rarity: ['core', 'common', 'uncommon', 'rare', 'epic', 'legendary', 'boss'],
};

export function isPlainObject(val: unknown): val is JsonObject {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

export function isObjectArray(val: unknown): val is JsonObject[] {
  if (!Array.isArray(val)) return false;
  if (val.length === 0) return true;
  return val.every((item) => isPlainObject(item));
}

export function isStringArray(val: unknown): val is string[] {
  return Array.isArray(val) && val.every((item) => typeof item === 'string');
}

export function createDefaultValueForType(type: FieldValueType): JsonValue {
  switch (type) {
    case 'number':
      return 0;
    case 'boolean':
      return false;
    case 'string_array':
    case 'array':
      return [];
    case 'object':
      return {};
    case 'string':
    default:
      return '';
  }
}

export function inferCollectionColumns(rows: JsonObject[]): InferredColumn[] {
  const keyOrder: string[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        keyOrder.push(key);
      }
    }
  }

  // Place primary display keys first (name/title before id, then role/type/category) while keeping custom keys in natural order
  const orderedKeys = [...keyOrder].sort((a, b) => {
    const aIdx = IDENTITY_PRIORITY_KEYS.indexOf(a);
    const bIdx = IDENTITY_PRIORITY_KEYS.indexOf(b);
    if (aIdx >= 0 && bIdx >= 0) return aIdx - bIdx;
    if (aIdx >= 0) return -1;
    if (bIdx >= 0) return 1;
    return keyOrder.indexOf(a) - keyOrder.indexOf(b);
  });

  return orderedKeys.map((key) => {
    let hasNumber = false;
    let hasBoolean = false;
    let hasString = false;
    let hasStringArray = false;
    let hasComplex = false;
    const stringValues = new Set<string>();

    for (const row of rows) {
      const v = row[key];
      if (v === undefined || v === null) continue;
      if (typeof v === 'number') hasNumber = true;
      else if (typeof v === 'boolean') hasBoolean = true;
      else if (typeof v === 'string') {
        hasString = true;
        if (v.trim()) stringValues.add(v);
      } else if (isStringArray(v)) {
        hasStringArray = true;
      } else {
        hasComplex = true;
      }
    }

    let kind: ColumnKind = 'string';
    let options: string[] | undefined;

    if (hasComplex) {
      kind = 'complex';
    } else if (hasStringArray && !hasNumber && !hasBoolean && !hasString) {
      kind = 'string_array';
    } else if (hasNumber && !hasString && !hasBoolean && !hasStringArray) {
      kind = 'number';
    } else if (hasBoolean && !hasNumber && !hasString && !hasStringArray) {
      kind = 'boolean';
    } else if (KNOWN_ENUM_OPTIONS[key]) {
      kind = 'enum';
      const merged = new Set([...KNOWN_ENUM_OPTIONS[key], ...stringValues]);
      options = Array.from(merged);
    } else {
      kind = 'string';
    }

    return {
      key,
      kind,
      options,
      isCoreIdentity: key === 'id' || key === 'name' || key === 'title',
    };
  });
}

export function createNewEntryFromSchema(
  rows: JsonObject[],
  columns: InferredColumn[],
  defaultName: string
): JsonObject {
  const count = rows.length + 1;
  if (columns.length === 0) {
    return {
      id: `entry_${count}`,
      name: defaultName,
      hp: 100,
      attack: 10,
      speed: 5,
    };
  }

  const template = rows[rows.length - 1] ?? {};
  const next: JsonObject = {};

  for (const col of columns) {
    const sample = template[col.key];
    if (col.key === 'id') {
      next[col.key] = `entry_${count}`;
    } else if (col.key === 'name' || col.key === 'title') {
      next[col.key] = defaultName;
    } else if (typeof sample === 'number') {
      next[col.key] = sample;
    } else if (typeof sample === 'boolean') {
      next[col.key] = sample;
    } else if (typeof sample === 'string') {
      next[col.key] = col.kind === 'enum' ? sample : '';
    } else if (Array.isArray(sample)) {
      next[col.key] = [];
    } else if (isPlainObject(sample)) {
      const cloned: JsonObject = {};
      for (const [subKey, subVal] of Object.entries(sample)) {
        if (typeof subVal === 'number') cloned[subKey] = 0;
        else if (typeof subVal === 'boolean') cloned[subKey] = false;
        else if (typeof subVal === 'string') cloned[subKey] = '';
        else if (Array.isArray(subVal)) cloned[subKey] = [];
        else if (isPlainObject(subVal)) cloned[subKey] = {};
        else cloned[subKey] = null;
      }
      next[col.key] = cloned;
    } else {
      next[col.key] =
        col.kind === 'number'
          ? 0
          : col.kind === 'boolean'
            ? false
            : col.kind === 'string_array'
              ? []
              : col.kind === 'complex'
                ? {}
                : col.options?.[0] ?? '';
    }
  }

  return next;
}

export function setValueAtPath(
  root: JsonValue,
  path: Array<string | number>,
  nextVal: JsonValue
): JsonValue {
  if (path.length === 0) return nextVal;
  const [head, ...rest] = path;
  if (Array.isArray(root) && typeof head === 'number') {
    const copy = [...root];
    copy[head] = setValueAtPath(copy[head] ?? null, rest, nextVal);
    return copy;
  }
  if (isPlainObject(root) && typeof head === 'string') {
    return {
      ...root,
      [head]: setValueAtPath(root[head] ?? null, rest, nextVal),
    };
  }
  return root;
}

export function deleteKeyAtPath(
  root: JsonValue,
  path: Array<string | number>
): JsonValue {
  if (path.length === 0) return root;
  if (path.length === 1) {
    const key = path[0];
    if (Array.isArray(root) && typeof key === 'number') {
      return root.filter((_, idx) => idx !== key);
    }
    if (isPlainObject(root) && typeof key === 'string') {
      const copy: JsonObject = {};
      for (const [k, v] of Object.entries(root)) {
        if (k !== key) copy[k] = v;
      }
      return copy;
    }
    return root;
  }
  const [head, ...rest] = path;
  if (Array.isArray(root) && typeof head === 'number') {
    const copy = [...root];
    copy[head] = deleteKeyAtPath(copy[head] ?? null, rest);
    return copy;
  }
  if (isPlainObject(root) && typeof head === 'string') {
    return {
      ...root,
      [head]: deleteKeyAtPath(root[head] ?? null, rest),
    };
  }
  return root;
}

export function summarizeComplexValue(val: JsonValue): string {
  if (Array.isArray(val)) {
    if (val.length === 0) return '[ ]';
    if (isStringArray(val)) {
      return val.slice(0, 3).join(', ') + (val.length > 3 ? ` +${val.length - 3}` : '');
    }
    return `[${val.length}]`;
  }
  if (isPlainObject(val)) {
    const keys = Object.keys(val);
    if (keys.length === 0) return '{ }';
    const preview = keys
      .slice(0, 2)
      .map((k) => {
        const v = val[k];
        if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') {
          return `${k}: ${v}`;
        }
        return k;
      })
      .join(', ');
    return `{ ${preview}${keys.length > 2 ? ` +${keys.length - 2}` : ''} }`;
  }
  return String(val ?? '');
}

export function slugifyJsonFilePath(raw: string, fallbackSlug = 'custom-balance'): string {
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned) return `data/${fallbackSlug}.json`;
  // Reject traversal
  const safeParts = cleaned
    .split('/')
    .map((p) => p.trim())
    .filter((p) => p && p !== '.' && p !== '..');
  if (safeParts.length === 0) return `data/${fallbackSlug}.json`;

  let joined = safeParts.join('/');
  if (!joined.includes('/')) {
    joined = `data/${joined}`;
  }
  if (!joined.toLowerCase().endsWith('.json')) {
    joined = `${joined}.json`;
  }
  return joined;
}

export function slugifyIdentifier(raw: string, fallback = 'entity'): string {
  const norm = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return norm || fallback;
}

// ============================================================================
// Chat -> Entity & Balance Editor (Explicit-Intent Gate & Session Consolidator)
// ============================================================================

export interface BalanceUpsertPlan {
  path: string;
  mode: 'create' | 'replace' | 'merge' | 'append';
  data: JsonObject | JsonObject[];
  usedSessionHistory: boolean;
  extractedCount: number;
}

/**
 * STRICT explicit-intent check: returns true ONLY when the user explicitly asks
 * the chat to create, generate, save, convert, or update a JSON / balance /
 * entity file (or uses `/balance` / `/gamedata`).
 * Never triggers on casual brainstorming like "e se o mago tiver hp 5, mana 10?".
 */
export function hasExplicitBalanceJsonIntent(userMessage: string): boolean {
  const text = userMessage.trim();
  if (!text) return false;
  if (/^\/(?:balance|gamedata|entityjson)\b/i.test(text)) return true;

  const lower = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  // Reject purely exploratory/question brainstorms unless they clearly command file/JSON creation
  const actionVerb =
    /\b(cria|criar|crie|gera|gerar|gere|monta|montar|monte|transforma|transformar|transforme|converte|converter|converta|salva|salvar|salve|grava|gravar|grave|exporta|exportar|exporte|adiciona|adicionar|adicione|atualiza|atualizar|atualize|coloca|colocar|coloque|insere|inserir|insira|create|generate|build|convert|turn|transform|save|write|export|add|update|put)\b/;

  const targetArtifact =
    /\b(json|arquivo|file|balance\s*editor|entity\s*&\s*balance|entity\s*editor|gamedata|tabela\s+de\s+balance|arquivo\s+de\s+balance|arquivo\s+de\s+entidad|balanceamento|\.json)\b/;

  if (actionVerb.test(lower) && targetArtifact.test(lower)) {
    return true;
  }

  // Also allow explicit `@data/something.json` + update/add verb
  if (actionVerb.test(lower) && /@[^\s]+\.json\b/i.test(text)) {
    return true;
  }

  return false;
}

export function referencesConversationHistory(userMessage: string): boolean {
  const lower = userMessage
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  return /\b(conversa|historico|sessao|brainstorm|decidimos|fechamos|combinamos|discutimos|falamos|acima|anterior|anteriores|esses\s+valores|essas\s+infos|esses\s+stats|esses\s+dados|da\s+conversa|do\s+chat|history|session|above|earlier|agreed|discussed|previous|those\s+values|those\s+stats)\b/.test(
    lower
  );
}

const STOP_ATTRIBUTE_KEYS = new Set([
  'um',
  'uma',
  'uns',
  'umas',
  'o',
  'a',
  'os',
  'as',
  'de',
  'do',
  'da',
  'dos',
  'das',
  'em',
  'no',
  'na',
  'nos',
  'nas',
  'com',
  'para',
  'pra',
  'pro',
  'por',
  'que',
  'e',
  'ou',
  'se',
  'json',
  'arquivo',
  'file',
  'cria',
  'criar',
  'crie',
  'gera',
  'gerar',
  'gere',
  'salva',
  'salvar',
  'salve',
  'transforma',
  'transformar',
  'converte',
  'converter',
  'atualiza',
  'atualizar',
  'adiciona',
  'adicionar',
  'balance',
  'editor',
  'entity',
  'gamedata',
  'card',
  'kanban',
  'the',
  'a',
  'an',
  'to',
  'in',
  'on',
  'of',
  'with',
  'for',
  'and',
  'or',
  'into',
  'from',
  'create',
  'generate',
  'save',
  'convert',
  'update',
  'add',
  'data',
  'valores',
  'valor',
  'stats',
  'atributos',
  'campos',
  'colunas',
]);

function parseScalarToken(rawVal: string): JsonPrimitive {
  const trimmed = rawVal.trim().replace(/^["']|["']$/g, '');
  const lower = trimmed.toLowerCase();
  if (lower === 'true' || lower === 'sim' || lower === 'yes') return true;
  if (lower === 'false' || lower === 'nao' || lower === 'não' || lower === 'no') return false;
  // Support Brazilian decimal comma when clearly numeric like "3,5"
  const numericCandidate = /^-?\d+(?:[.,]\d+)?$/.test(trimmed) ? trimmed.replace(',', '.') : trimmed;
  if (/^-?\d+(?:\.\d+)?$/.test(numericCandidate)) {
    const num = Number(numericCandidate);
    if (!Number.isNaN(num)) return num;
  }
  return trimmed;
}

function normalizeAttrKey(rawKey: string): string {
  const cleaned = rawKey
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_]/g, '');
  return cleaned;
}

export interface ParsedEntityAttributes {
  entityName: string | null;
  attrs: JsonObject;
}

/**
 * Extracts loose key/value attributes from a single line or message, such as:
 * - "hp 5, mana 10, vel 7"
 * - "Mago: hp 60, mana 120, vel 5, critico 0.15"
 * - "goblin - hp=40; ataque=12; voador=true"
 */
export function parseLooseAttributesSegments(rawText: string): ParsedEntityAttributes[] {
  // Strip slash command prefix and @mentions/paths so paths don't confuse key-value parsing
  const cleanedText = rawText
    .replace(/^\/(?:balance|gamedata|entityjson)\s+/i, '')
    .replace(/@[^\s,;!?()[\]{}"']+/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ');

  const lines = cleanedText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const results: ParsedEntityAttributes[] = [];

  for (const line of lines) {
    let working = line.replace(/^[-*•]\s*/, '');
    let entityName: string | null = null;

    // Check leading "EntityName: attr1 val1, attr2 val2" or "EntityName (boss): ..."
    const prefixMatch = /^([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9 _-]{1,36}?)\s*(?:\([^)]+\))?\s*[:\-–]\s*(.+)$/.exec(
      working
    );
    if (prefixMatch) {
      const candidateLabel = prefixMatch[1].trim();
      const rest = prefixMatch[2].trim();
      const lowerLabel = candidateLabel
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      // Only treat as entity name if the prefix isn't an instruction phrase or a single stat key
      const looksLikeInstruction =
        /\b(cria|criar|gera|gerar|salva|salvar|transforma|converte|atualiza|adiciona|json|arquivo|balance|stats|atributos|valores|entidade|dados|create|generate|save)\b/.test(
          lowerLabel
        );
      const restHasNumber = /-?\d+/.test(rest);
      const restLooksScalarOnly = /^-?\d+(?:[.,]\d+)?$/.test(rest) || /^(true|false|sim|nao|não|yes|no)$/i.test(rest);

      if (!looksLikeInstruction && !restLooksScalarOnly && restHasNumber) {
        const cleanedLabel = candidateLabel
          .replace(
            /^(?:(?:pensei\s+em|pensando\s+em|e\s+se|que\s+tal|vamos\s+(?:testar|fazer|usar|deixar)|acho\s+que|talvez|quero|pode\s+ser|sobre|para|pra|pro|maybe|what\s+about|how\s+about|let'?s\s+try|for)\s+)+/i,
            ''
          )
          .replace(/^(?:(?:um|uma|o|a|os|as|no|na|do|da|the|an?)\s+)+/i, '')
          .trim();
        entityName = cleanedLabel || candidateLabel;
        working = rest;
      } else if (looksLikeInstruction) {
        working = rest;
      }
    }

    const attrs: JsonObject = {};

    // First try explicit key=val or key: val pairs across the line
    const kvRegex =
      /\b([A-Za-zÀ-ÿ_][A-Za-zÀ-ÿ0-9_]{0,28})\s*(?:[:=]|\s+(?:para|pra|em|to|at)?\s*)(-?\d+(?:[.,]\d+)?|\btrue\b|\bfalse\b|\bsim\b|\bn[aã]o\b|\byes\b|\bno\b)/gi;
    let m: RegExpExecArray | null;
    while ((m = kvRegex.exec(working)) !== null) {
      const rawKey = m[1];
      const normKey = normalizeAttrKey(rawKey);
      const lowerKey = normKey.toLowerCase();
      if (!normKey || STOP_ATTRIBUTE_KEYS.has(lowerKey)) continue;
      attrs[normKey] = parseScalarToken(m[2]);
    }

    // Also pick up explicit string fields written with `key: value` or `key=value` (e.g., `role: mage`, `elemento: fogo`, `rarity=rare`)
    const strKvRegex =
      /\b([A-Za-zÀ-ÿ_][A-Za-zÀ-ÿ0-9_]{1,24})\s*[:=]\s*("[^"]+"|'[^']+'|[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9_-]{1,28})/g;
    while ((m = strKvRegex.exec(working)) !== null) {
      const rawKey = m[1];
      const normKey = normalizeAttrKey(rawKey);
      const lowerKey = normKey.toLowerCase();
      if (!normKey || STOP_ATTRIBUTE_KEYS.has(lowerKey) || normKey in attrs) continue;
      attrs[normKey] = parseScalarToken(m[2]);
    }

    // Also try entity name hint inside single-line instructions like "cria um mago com hp 5, mana 10, vel 7"
    if (!entityName && Object.keys(attrs).length > 0) {
      const namedMatch =
        /\b(?:entidade|personagem|inimigo|boss|classe|heroi|herói|item|arma|monstro|mago|guerreiro|arqueiro|goblin|slime|entity|character|enemy|class|hero)\s+(?:chamado|chamada|named)?\s*["']?([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9_-]{1,28})["']?/i.exec(
          line
        );
      if (namedMatch) {
        const candidate = namedMatch[1].trim();
        const lowerCand = candidate
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase();
        if (!STOP_ATTRIBUTE_KEYS.has(lowerCand) && !(lowerCand in attrs)) {
          entityName = candidate;
        }
      }
    }

    if (Object.keys(attrs).length > 0) {
      results.push({ entityName, attrs });
    }
  }

  return results;
}

function extractTargetJsonPath(
  userMessage: string,
  referencedFiles: string[]
): { path: string; isExistingRef: boolean } | null {
  const refJson = referencedFiles.find((f) => f.toLowerCase().endsWith('.json'));
  if (refJson) {
    return { path: refJson, isExistingRef: true };
  }
  const explicitFileMatch = /\b([A-Za-z0-9_./-]+\.json)\b/i.exec(userMessage);
  if (explicitFileMatch) {
    const candidate = slugifyJsonFilePath(explicitFileMatch[1]);
    return { path: candidate, isExistingRef: false };
  }
  return null;
}

/**
 * Consolidates loose attributes from the current message and (when requested or
 * needed) chronologically across the current chat session history so later
 * brainstorm decisions override earlier values.
 */
export function buildBalanceUpsertPlanFromChat(
  currentMessage: string,
  sessionHistory: Array<{ role: string; text: string }>,
  referencedFiles: string[],
  existingJsonPaths: string[]
): BalanceUpsertPlan | null {
  const inlineSegments = parseLooseAttributesSegments(currentMessage);
  const asksForHistory = referencesConversationHistory(currentMessage);
  const shouldScanHistory = asksForHistory || inlineSegments.length === 0;

  const entityMap = new Map<string, { displayName: string; attrs: JsonObject }>();
  const looseBag: JsonObject = {};
  let usedSessionHistory = false;

  const ingestSegments = (segments: ParsedEntityAttributes[], fromHistory: boolean) => {
    for (const seg of segments) {
      if (fromHistory) usedSessionHistory = true;
      if (seg.entityName) {
        const key = slugifyIdentifier(seg.entityName);
        const existing = entityMap.get(key);
        if (existing) {
          existing.attrs = { ...existing.attrs, ...seg.attrs };
        } else {
          entityMap.set(key, {
            displayName: seg.entityName,
            attrs: { ...seg.attrs },
          });
        }
      } else {
        Object.assign(looseBag, seg.attrs);
      }
    }
  };

  if (shouldScanHistory) {
    for (const msg of sessionHistory) {
      // Primarily read user brainstorm messages; avoid parsing system/error messages
      if (msg.role !== 'user') continue;
      const segs = parseLooseAttributesSegments(msg.text);
      if (segs.length > 0) {
        ingestSegments(segs, true);
      }
    }
  }

  if (inlineSegments.length > 0) {
    ingestSegments(inlineSegments, false);
  }

  const hasEntities = entityMap.size > 0;
  const hasLoose = Object.keys(looseBag).length > 0;
  if (!hasEntities && !hasLoose) {
    return null;
  }

  // If both named entities and trailing loose overrides exist (e.g. brainstorm refined the single entity's mana)
  if (hasEntities && hasLoose && entityMap.size === 1) {
    const first = Array.from(entityMap.values())[0];
    first.attrs = { ...first.attrs, ...looseBag };
  }

  const lowerMsg = currentMessage
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const wantsConfigObject =
    !hasEntities &&
    /\b(config|configuracao|parametros|parametro|settings|curva|global)\b/.test(lowerMsg);

  const explicitTarget = extractTargetJsonPath(currentMessage, referencedFiles);
  const existingSet = new Set(existingJsonPaths.map((p) => p.toLowerCase()));

  let targetPath: string;
  let mode: BalanceUpsertPlan['mode'] = 'create';

  if (explicitTarget) {
    targetPath = explicitTarget.path;
    const existsAlready =
      explicitTarget.isExistingRef || existingSet.has(targetPath.toLowerCase());
    if (existsAlready) {
      mode = /\b(substitui|sobrescrev|replace|overwrite)\b/.test(lowerMsg) ? 'replace' : 'merge';
    } else {
      mode = 'create';
    }
  } else if (hasEntities) {
    const firstSlug = slugifyIdentifier(Array.from(entityMap.keys())[0] ?? 'entities');
    targetPath =
      entityMap.size === 1
        ? `data/${firstSlug}.json`
        : 'data/custom-entities.json';
    mode = existingSet.has(targetPath.toLowerCase()) ? 'merge' : 'create';
  } else {
    targetPath = wantsConfigObject ? 'data/custom-config.json' : 'data/custom-balance.json';
    mode = existingSet.has(targetPath.toLowerCase()) ? 'merge' : 'create';
  }

  if (wantsConfigObject) {
    return {
      path: targetPath,
      mode,
      data: { ...looseBag },
      usedSessionHistory,
      extractedCount: Object.keys(looseBag).length,
    };
  }

  const rows: JsonObject[] = [];
  if (hasEntities) {
    for (const [slug, entry] of entityMap.entries()) {
      rows.push({
        id: slug,
        name: entry.displayName,
        ...entry.attrs,
      });
    }
  } else {
    rows.push({
      id: 'entity_1',
      name: 'Custom Entity',
      ...looseBag,
    });
  }

  return {
    path: targetPath,
    mode,
    data: rows,
    usedSessionHistory,
    extractedCount: rows.length,
  };
}

/**
 * Merges incoming JSON data into an existing JSON file while keeping compatibility
 * with the Entity & Balance Editor.
 */
export function mergeGameDataPayload(
  existing: JsonValue | null,
  incoming: JsonValue,
  mode: 'create' | 'replace' | 'merge' | 'append'
): JsonValue {
  if (mode === 'create' || mode === 'replace' || existing === null) {
    return incoming;
  }

  // Both arrays of objects -> upsert by id/name or append
  if (Array.isArray(existing) && Array.isArray(incoming)) {
    if (mode === 'append') {
      return [...existing, ...incoming];
    }
    const next = [...existing];
    for (const item of incoming) {
      if (!isPlainObject(item)) {
        next.push(item);
        continue;
      }
      const matchIdx = next.findIndex((row) => {
        if (!isPlainObject(row)) return false;
        if (typeof item.id === 'string' && typeof row.id === 'string' && item.id === row.id) {
          return true;
        }
        if (
          typeof item.name === 'string' &&
          typeof row.name === 'string' &&
          item.name.toLowerCase() === row.name.toLowerCase()
        ) {
          return true;
        }
        return false;
      });
      if (matchIdx >= 0 && isPlainObject(next[matchIdx])) {
        next[matchIdx] = { ...(next[matchIdx] as JsonObject), ...item };
      } else {
        next.push(item);
      }
    }
    return next;
  }

  // Existing is array, incoming is single object -> append/upsert single entry
  if (Array.isArray(existing) && isPlainObject(incoming)) {
    return mergeGameDataPayload(existing, [incoming], mode);
  }

  // Both plain objects -> shallow-recursive merge
  if (isPlainObject(existing) && isPlainObject(incoming)) {
    const merged: JsonObject = { ...existing };
    for (const [k, v] of Object.entries(incoming)) {
      if (isPlainObject(v) && isPlainObject(merged[k])) {
        merged[k] = mergeGameDataPayload(merged[k], v, 'merge') as JsonObject;
      } else {
        merged[k] = v;
      }
    }
    return merged;
  }

  return incoming;
}

// ============================================================================
// Chat @ticket -> Kanban Card Intent & Markdown Extractor
// ============================================================================

export function hasExplicitKanbanCardIntent(userMessage: string): boolean {
  const lower = userMessage
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const hasVerb =
    /\b(monta|montar|monte|cria|criar|crie|adiciona|adicionar|adicione|gera|gerar|gere|faz|fazer|faca|coloca|colocar|coloque|create|build|make|add|turn)\b/.test(
      lower
    );
  const hasKanbanTarget = /\b(card|cards|cartao|cartoes|kanban|board|quadro)\b/.test(lower);

  return hasVerb && hasKanbanTarget;
}

/**
 * Guarantees that every linked ticket/file path appears as `@<path>` at the end
 * of a Kanban card's description (if not already present in the description).
 */
export function ensureDescriptionEndsWithLinkedRefs(
  description: string,
  linkedFiles: string[]
): string {
  const cleanFiles = Array.from(
    new Set(linkedFiles.map((f) => f.trim().replace(/\\/g, '/')).filter(Boolean))
  );
  if (cleanFiles.length === 0) return description;

  const trimmed = description.trim();
  const missingRefs = cleanFiles.filter((relPath) => !trimmed.includes(`@${relPath}`));
  if (missingRefs.length === 0) return trimmed;

  const suffix = missingRefs.map((relPath) => `@${relPath}`).join(' ');
  return trimmed ? `${trimmed}\n\n${suffix}` : suffix;
}

function parseFrontmatter(markdown: string): {
  meta: Record<string, string | string[]>;
  body: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(markdown);
  if (!match) {
    return { meta: {}, body: markdown };
  }
  const rawMeta = match[1];
  const body = match[2];
  const meta: Record<string, string | string[]> = {};
  for (const line of rawMeta.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(line.trim());
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const val = kv[2].trim();
    if (val.startsWith('[') && val.endsWith(']')) {
      meta[key] = val
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    } else {
      meta[key] = val.replace(/^["']|["']$/g, '');
    }
  }
  return { meta, body };
}

function humanizeFileStem(relPath: string): string {
  const fileName = relPath.split('/').pop() ?? relPath;
  const stem = fileName.replace(/\.[^.]+$/, '');
  return stem
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

export interface ExtractedKanbanCardDraft {
  title: string;
  description: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  labels: string[];
  column_id: string;
  linked_files: string[];
}

export function extractKanbanCardFromTicket(
  relPath: string,
  markdownContent: string,
  userInstruction: string,
  columns: KanbanColumn[],
  extraLinkedFiles: string[] = []
): ExtractedKanbanCardDraft {
  const { meta, body } = parseFrontmatter(markdownContent);
  const lines = body.split(/\r?\n/);

  // 1. Title: frontmatter title -> first H1 -> humanized filename
  let title = typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : '';
  if (!title) {
    const h1 = lines.find((l) => /^#\s+/.test(l.trim()));
    if (h1) {
      title = h1.trim().replace(/^#+\s+/, '').trim();
    }
  }
  if (!title) {
    title = humanizeFileStem(relPath);
  }

  // 2. Priority: frontmatter -> inline `Priority:` / `Prioridade:` -> instruction hint -> medium
  const priorityCandidates = [
    typeof meta.priority === 'string' ? meta.priority : '',
    ...(lines
      .filter((l) => /^\s*(?:[-*]\s*)?(?:priority|prioridade)\s*:/i.test(l))
      .map((l) => l.split(':').slice(1).join(':'))),
    userInstruction,
  ]
    .join(' ')
    .toLowerCase();

  let priority: ExtractedKanbanCardDraft['priority'] = 'medium';
  if (/\b(urgent|urgente|critica|crítica|p0)\b/.test(priorityCandidates)) priority = 'urgent';
  else if (/\b(high|alta|p1)\b/.test(priorityCandidates)) priority = 'high';
  else if (/\b(low|baixa|p3)\b/.test(priorityCandidates)) priority = 'low';

  // 3. Tags / Labels
  const labelSet = new Set<string>();
  const addTag = (raw: string) => {
    const clean = raw
      .trim()
      .replace(/^#/, '')
      .replace(/^["']|["']$/g, '')
      .toLowerCase();
    if (clean && clean.length <= 28) labelSet.add(clean);
  };

  for (const field of ['tags', 'labels']) {
    const v = meta[field];
    if (Array.isArray(v)) v.forEach(addTag);
    else if (typeof v === 'string') v.split(/[,;]+/).forEach(addTag);
  }

  for (const line of lines) {
    const tagLine = /^\s*(?:[-*]\s*)?(?:tags|labels|etiquetas)\s*:\s*(.+)$/i.exec(line);
    if (tagLine) {
      tagLine[1].split(/[,;\s]+/).forEach(addTag);
    }
  }

  // Add feature folder name if ticket lives in .loops/{feature}/
  const parts = relPath.replace(/\\/g, '/').split('/');
  if (parts[0] === '.loops' && parts.length >= 3 && parts[1]) {
    addTag(parts[1]);
  }
  if (labelSet.size === 0) {
    addTag('ticket');
  }

  // 4. Description: extract concise meaningful summary paragraphs & checklist bullets (skip H1 and metadata lines)
  const contentLines: string[] = [];
  let skippedFirstH1 = false;
  for (const rawLine of lines) {
    const t = rawLine.trim();
    if (!t) continue;
    if (!skippedFirstH1 && /^#\s+/.test(t)) {
      skippedFirstH1 = true;
      continue;
    }
    if (/^(?:[-*]\s*)?(?:tags|labels|etiquetas|priority|prioridade|status)\s*:/i.test(t)) {
      continue;
    }
    if (/^##+\s+/.test(t)) {
      contentLines.push(t.replace(/^#+\s+/, '') + ':');
    } else {
      contentLines.push(t);
    }
    if (contentLines.join('\n').length >= 320 || contentLines.length >= 6) break;
  }

  const baseDesc =
    contentLines.length > 0
      ? contentLines.join('\n')
      : `Implementar especificações descritas em ${title}.`;

  // 5. Column matching from userInstruction
  const lowerInstr = userInstruction
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  let columnId = columns.some((c) => c.id === 'todo')
    ? 'todo'
    : columns[0]?.id ?? 'todo';
  for (const col of columns) {
    const colTitleNorm = col.title
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    const colIdNorm = col.id.toLowerCase();
    if (
      (colTitleNorm.length >= 3 && lowerInstr.includes(colTitleNorm)) ||
      (colIdNorm.length >= 3 && lowerInstr.includes(colIdNorm))
    ) {
      columnId = col.id;
      break;
    }
  }

  const allLinked = Array.from(new Set([relPath, ...extraLinkedFiles].filter(Boolean)));
  const description = ensureDescriptionEndsWithLinkedRefs(baseDesc, allLinked);

  return {
    title,
    description,
    priority,
    labels: Array.from(labelSet).slice(0, 6),
    column_id: columnId,
    linked_files: allLinked,
  };
}
