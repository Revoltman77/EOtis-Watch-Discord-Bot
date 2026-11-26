import {
  formatDeviceDisplayName,
  resolveEffectiveStatus,
  resolveInterventionPlan,
  resolveRestartPlan,
  translateReason,
} from './devices.js';
import { formatDateTimeFr, formatDuration, formatRelativeFr } from './format.js';

function followUpLine(ref) {
  return `Suivi : https://eotisline.fr/home?elevatorRef=${encodeURIComponent(ref)}`;
}

function compose(lines) {
  return lines.filter((l) => l !== null && l !== undefined).join('\n');
}

export function buildSmsMessage(data, extra = {}) {
  const effectiveStatus = extra.effectiveStatus || resolveEffectiveStatus(data);
  const { kind, label, ref } = formatDeviceDisplayName(extra.device, data);
  const isUpdate = extra.eventType === 'incident_update';
  const isReminder = extra.eventType === 'stale_reminder';
  const lines = [];

  switch (effectiveStatus) {
    case 'PENDING_INTERV': {
      lines.push(
        isReminder
          ? `⏰ RAPPEL — ${kind.label.toUpperCase()} EN ATTENTE`
          : isUpdate
            ? `🟠 MISE À JOUR — ${kind.label.toUpperCase()}`
            : `🟠 ${kind.label.toUpperCase()} — INTERVENTION DEMANDÉE`,
        `${label} (${ref})`,
        data.building || null,
        ''
      );

      if (isReminder && extra.incidentDurationMs) {
        lines.push(`Toujours en attente depuis ${formatDuration(extra.incidentDurationMs)}.`, '');
      }
      if (isUpdate && extra.changedFields?.length) {
        lines.push('Nouveauté : ' + extra.changedFields.map((c) => `${c.label}: ${c.after}`).join(' | '), '');
      }

      const reason = translateReason(data.requestReason || data.lastRequestReason);
      if (reason) lines.push(`Motif : ${reason}`);
      if (data.callTime) {
        lines.push(`Signalé le ${formatDateTimeFr(data.callTime)} (${formatRelativeFr(data.callTime)})`);
      }

      const plan = resolveInterventionPlan(data);
      if (plan.mode === 'DELAY') {
        if (plan.ht1) lines.push(`Intervention : le ${formatDateTimeFr(plan.ht1)} (${formatRelativeFr(plan.ht1)})`);
        if (plan.delay) lines.push(`Délai : ${plan.delay}`);
      } else if (plan.mode === 'LATER') {
        lines.push('Intervention planifiée ultérieurement');
      } else {
        lines.push('Intervention planifiée prochainement');
      }

      if (data.repairStep) lines.push(`Avancement : ${data.repairStep}`);
      if (data.comment) lines.push(`Otis : ${data.comment}`);
      lines.push('', followUpLine(ref));
      return compose(lines);
    }

    case 'STOPPED': {
      lines.push(
        isReminder
          ? `⏰ RAPPEL — ${kind.label.toUpperCase()} TOUJOURS ${kind.stoppedAdjective.toUpperCase()}`
          : isUpdate
            ? `🛠️ MISE À JOUR — ${kind.label.toUpperCase()}`
            : `🔴 ${kind.label.toUpperCase()} ${kind.stoppedAdjective.toUpperCase()}`,
        `${label} (${ref})`,
        data.building || null,
        data.unitPosition ? `Position : ${data.unitPosition}` : null,
        ''
      );

      if (isReminder && extra.incidentDurationMs) {
        lines.push(`Indisponible depuis ${formatDuration(extra.incidentDurationMs)} sans évolution.`, '');
      }
      if (isUpdate && extra.changedFields?.length) {
        lines.push('Nouveauté : ' + extra.changedFields.map((c) => `${c.label}: ${c.after}`).join(' | '), '');
      }

      const reason = translateReason(data.stopReason);
      if (reason) lines.push(`Motif : ${reason}`);
      if (data.repairStep) lines.push(`Étape : ${data.repairStep}`);
      if (data.comment) lines.push(`Otis : ${data.comment}`);
      if (data.stopDate) {
        lines.push(`Arrêté depuis le ${formatDateTimeFr(data.stopDate)} (${formatRelativeFr(data.stopDate)})`);
      }
      const restart = resolveRestartPlan(data);
      if (restart.mode === 'SCHEDULED') {
        lines.push(`Reprise estimée : ${formatDateTimeFr(restart.date)} (${formatRelativeFr(restart.date)})`);
      }
      lines.push('', followUpLine(ref));
      return compose(lines);
    }

    case 'WORKING': {
      lines.push(
        `🟢 RETOUR À LA NORMALE — ${kind.label.toUpperCase()}`,
        `${label} (${ref})`,
        data.building || null,
        '',
        `${kind.definite} fonctionne de nouveau normalement.`
      );
      if (extra.resolvedDurationMs !== null && extra.resolvedDurationMs !== undefined) {
        lines.push(`Durée d'indisponibilité : ${formatDuration(extra.resolvedDurationMs)}`);
      }
      if (data.lastJobRemarks) lines.push(`Technicien : ${data.lastJobRemarks}`);
      lines.push('', followUpLine(ref));
      return compose(lines);
    }

    case 'NO_CONTRACT': {
      lines.push(
        `⚫ HORS CONTRAT OTIS — ${kind.label.toUpperCase()}`,
        `${label} (${ref})`,
        data.building || null,
        '',
        "Cet appareil n'est plus sous contrat de maintenance Otis.",
        '',
        followUpLine(ref)
      );
      return compose(lines);
    }

    default: {
      lines.push(
        `⚪ STATUT INCONNU — ${kind.label.toUpperCase()}`,
        `${label} (${ref})`,
        data.building || null,
        '',
        `Statut brut : ${effectiveStatus}`,
        '',
        followUpLine(ref)
      );
      return compose(lines);
    }
  }
}
