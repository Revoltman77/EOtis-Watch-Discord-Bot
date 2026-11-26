/**
 * Modèle métier des appareils et statuts E-Otis Line.
 * Aligné sur le fonctionnement réel du portail officiel eotisline.fr :
 *  - Types d'appareils : Ascenseur, Porte automatique, Portail, Escalator, Monte-charge
 *  - Statuts officiels : WORKING, PENDING_INTERV, STOPPED + détection hors contrat (actif=false)
 *  - Icônes SVG dynamiques (3 familles × 3 statuts = 9 icônes officielles)
 *  - Traduction automatique des codes motifs i18n renvoyés par l'API
 */

export const DEVICE_KINDS = {
  elevator: {
    key: 'elevator',
    label: 'Ascenseur',
    emoji: '🛗',
    iconPrefix: 'elevator',
    feminine: false,
    definite: "L'ascenseur",
    indefinite: 'un ascenseur',
    stoppedAdjective: 'arrêté',
    workingAdjective: 'fonctionnel',
    repairedAdjective: 'réparé',
  },
  door: {
    key: 'door',
    label: 'Porte automatique',
    emoji: '🚪',
    iconPrefix: 'doors',
    feminine: true,
    definite: 'La porte',
    indefinite: 'une porte',
    stoppedAdjective: 'arrêtée',
    workingAdjective: 'fonctionnelle',
    repairedAdjective: 'réparée',
  },
  portal: {
    key: 'portal',
    label: 'Portail',
    emoji: '🚧',
    iconPrefix: 'doors',
    feminine: false,
    definite: 'Le portail',
    indefinite: 'un portail',
    stoppedAdjective: 'arrêté',
    workingAdjective: 'fonctionnel',
    repairedAdjective: 'réparé',
  },
  escalator: {
    key: 'escalator',
    label: 'Escalator',
    emoji: '🪜',
    iconPrefix: 'escalator',
    feminine: false,
    definite: "L'escalator",
    indefinite: 'un escalator',
    stoppedAdjective: 'arrêté',
    workingAdjective: 'fonctionnel',
    repairedAdjective: 'réparé',
  },
  freight: {
    key: 'freight',
    label: 'Monte-charge',
    emoji: '📦',
    iconPrefix: 'elevator',
    feminine: false,
    definite: 'Le monte-charge',
    indefinite: 'un monte-charge',
    stoppedAdjective: 'arrêté',
    workingAdjective: 'fonctionnel',
    repairedAdjective: 'réparé',
  },
};

export const VALID_TYPE_OVERRIDES = ['auto', ...Object.keys(DEVICE_KINDS)];

export const STATUS_META = {
  WORKING: {
    key: 'WORKING',
    label: 'En fonctionnement',
    shortLabel: 'Fonctionnel',
    emoji: '🟢',
    color: 0x3ba55d,
    category: 'up',
  },
  PENDING_INTERV: {
    key: 'PENDING_INTERV',
    label: 'Intervention demandée',
    shortLabel: 'Intervention',
    emoji: '🟠',
    color: 0xe67e22,
    category: 'down',
  },
  STOPPED: {
    key: 'STOPPED',
    label: "À l'arrêt",
    shortLabel: 'Arrêté',
    emoji: '🔴',
    color: 0xed4245,
    category: 'down',
  },
  NO_CONTRACT: {
    key: 'NO_CONTRACT',
    label: 'Hors contrat Otis',
    shortLabel: 'Hors contrat',
    emoji: '⚫',
    color: 0x747f8d,
    category: 'unknown',
  },
};

/**
 * Codes motifs i18n connus sur eotisline.fr (/assets/i18n/fr.json).
 */
export const REASON_TRANSLATIONS = {
  door_issue: 'Problème de portes',
  noise: 'Bruit anormal',
  button_issue: 'Problème de boutons',
  light_issue: 'Éclairage défaillant',
  other_issue: 'Autre dysfonctionnement',
  'home-unavailable': 'Indisponible',
  'home-elevator-unavailable': 'Indisponible',
};

/**
 * Détermine le profil d'appareil (elevator, door, portal, escalator, freight).
 * Priorité :
 *  1. Surcharge explicite choisie par l'utilisateur (`typeOverride !== 'auto'`)
 *  2. Type renvoyé par l'API E-Otis Line (`data.type`) + indice `unitPosition`
 *  3. Défaut : `elevator`
 */
export function resolveDeviceKind({ typeOverride, apiType, unitPosition, label } = {}) {
  if (typeOverride && typeOverride !== 'auto' && DEVICE_KINDS[typeOverride]) {
    return DEVICE_KINDS[typeOverride];
  }

  const normalizedType = String(apiType || '').trim().toUpperCase();
  const contextHint = `${normalizedType} ${String(unitPosition || '').toUpperCase()} ${String(label || '').toUpperCase()}`;

  if (
    normalizedType.includes('ESCALATOR') ||
    normalizedType.includes('TROTTOIR') ||
    normalizedType.includes('TRAVELATOR')
  ) {
    return DEVICE_KINDS.escalator;
  }

  if (
    normalizedType.includes('PORTAIL') ||
    normalizedType.includes('BARRIERE') ||
    normalizedType.includes('GATE')
  ) {
    return DEVICE_KINDS.portal;
  }

  if (
    normalizedType === 'PORTE' ||
    normalizedType === 'PORTIS PTE' ||
    normalizedType.includes('PORTE') ||
    normalizedType.includes('PORTIS') ||
    normalizedType.includes('DOOR')
  ) {
    // Si l'intitulé ou la position indique explicitement un portail/barrière/parking
    if (/\b(PORTAIL|BARRI[EÈ]RE|GRILLE)\b/.test(contextHint)) {
      return DEVICE_KINDS.portal;
    }
    return DEVICE_KINDS.door;
  }

  if (
    normalizedType.includes('MC NON ACC') ||
    normalizedType.includes('MONTE-CHARGE') ||
    normalizedType.includes('MONTE CHARGE') ||
    normalizedType.includes('FREIGHT')
  ) {
    return DEVICE_KINDS.freight;
  }

  return DEVICE_KINDS.elevator;
}

/**
 * Résout le statut effectif en tenant compte de `actif === false`
 * (sur le portail eotisline.fr, actif === false && WORKING => appareil hors contrat).
 */
export function resolveEffectiveStatus(data) {
  if (!data) return 'UNKNOWN';
  if (data.actif === false && data.status === 'WORKING') {
    return 'NO_CONTRACT';
  }
  return data.status || 'UNKNOWN';
}

export function statusMeta(status) {
  return (
    STATUS_META[status] || {
      key: status || 'UNKNOWN',
      label: status || 'Statut inconnu',
      shortLabel: status || 'Inconnu',
      emoji: '⚪',
      color: 0x99aab5,
      category: 'unknown',
    }
  );
}

/**
 * Traduit un motif brut de l'API (code i18n ou texte français).
 */
export function translateReason(reason) {
  if (!reason) return null;
  const trimmed = String(reason).trim();
  if (!trimmed) return null;
  return REASON_TRANSLATIONS[trimmed] || REASON_TRANSLATIONS[trimmed.toLowerCase()] || trimmed;
}

/**
 * Calcule la clé et l'URL de l'icône SVG officielle eotisline.fr
 * en croisant le type d'appareil (elevator / doors / escalator) et le statut.
 */
export function resolveIconSpec(kind, status) {
  const validSvgStatuses = new Set(['WORKING', 'PENDING_INTERV', 'STOPPED']);
  if (!validSvgStatuses.has(status)) return null;
  const prefix = kind?.iconPrefix || 'elevator';
  const key = `${prefix}-${status}`;
  return {
    key,
    url: `https://eotisline.fr/assets/imgs/${key}.svg`,
  };
}

/**
 * Calcule le nom d'affichage propre d'un appareil.
 */
export function formatDeviceDisplayName(deviceConfig, apiData) {
  const kind = resolveDeviceKind({
    typeOverride: deviceConfig?.type_override || deviceConfig?.type,
    apiType: apiData?.type || deviceConfig?.detected_type,
    unitPosition: apiData?.unitPosition || deviceConfig?.unit_position,
    label: deviceConfig?.label,
  });
  const ref = deviceConfig?.ref || apiData?.ref || 'N/A';
  const label = deviceConfig?.label?.trim() || `${kind.label} ${ref}`;
  return { kind, label, ref };
}

/**
 * Reproduit la logique officielle `displaymode()` / `getDelayText()` d'eotisline.fr
 * pour le statut PENDING_INTERV.
 */
export function resolveInterventionPlan(data, nowMs = Date.now()) {
  const ht1Ms = data?.ht1 ? Date.parse(data.ht1) : Number.NaN;
  const hasValidHt1 = !Number.isNaN(ht1Ms);
  const delay = data?.interventionDelay?.trim() || null;

  if (hasValidHt1 && nowMs > ht1Ms) {
    return { mode: 'LATER', ht1: data.ht1, delay, expired: true };
  }
  if (delay || hasValidHt1) {
    return { mode: 'DELAY', ht1: hasValidHt1 ? data.ht1 : null, delay, expired: false };
  }
  return { mode: 'SOON', ht1: null, delay: null, expired: false };
}

/**
 * Reproduit la logique officielle `shouldDisplayDate()` d'eotisline.fr
 * pour le statut STOPPED.
 */
export function resolveRestartPlan(data, nowMs = Date.now()) {
  const restartMs = data?.estimatedRestartDate ? Date.parse(data.estimatedRestartDate) : Number.NaN;
  if (Number.isNaN(restartMs)) {
    return { mode: 'SOON', date: null, expired: false };
  }
  if (restartMs > nowMs) {
    return { mode: 'SCHEDULED', date: data.estimatedRestartDate, expired: false };
  }
  return { mode: 'EXPIRED', date: data.estimatedRestartDate, expired: true };
}

/**
 * Nettoie un payload API avant stockage en base SQLite pour économiser l'espace :
 *  - Supprime `token` (jeton jetable de 44 caractères inutile en historique)
 *  - Supprime `showUCQuestion` (drapeau UI)
 *  - Supprime toutes les clés nulles / vides / undefined
 *  - Optionnellement omet `building` / `type` dans `history` (déjà stockés dans `devices`)
 */
export function compactApiData(data, { omitStaticMeta = false } = {}) {
  if (!data || typeof data !== 'object') return {};
  const SKIP_ALWAYS = new Set(['token', 'showUCQuestion']);
  const SKIP_STATIC = new Set(['building', 'type', 'ref', 'id']);
  const out = {};

  for (const [k, v] of Object.entries(data)) {
    if (SKIP_ALWAYS.has(k)) continue;
    if (omitStaticMeta && SKIP_STATIC.has(k)) continue;
    if (v === null || v === undefined || v === '') continue;
    out[k] = typeof v === 'string' ? v.trim() : v;
  }
  return out;
}
