export function getBirthYear(dateStr: string | null | undefined): number {
  if (!dateStr) return 0;
  const sanitized = dateStr.replaceAll('-', '/');
  const parts = sanitized.split('/');
  const yearPart = parts.find(p => p.length === 4);
  if (yearPart) {
    return parseInt(yearPart) || 0;
  }
  const lastPart = parts[parts.length - 1];
  const firstPart = parts[0];
  if (lastPart && lastPart.length === 4) return parseInt(lastPart) || 0;
  if (firstPart && firstPart.length === 4) return parseInt(firstPart) || 0;
  return parseInt(lastPart || firstPart || '0');
}

export function getKelompokUmur(birthDate: string | null | undefined): string {
  if (!birthDate) return '10'; // Default to KU 10 if not defined
  const birthYear = getBirthYear(birthDate);
  if (birthYear === 0) return '10';
  const currentYear = 2026;
  const age = currentYear - birthYear;
  if (age <= 6) return '6';
  if (age <= 8) return '8';
  if (age <= 10) return '10';
  if (age <= 12) return '12';
  if (age <= 14) return '14';
  if (age <= 16) return '16';
  return 'Senior';
}

export function normalizeGender(genderStr: string | null | undefined): 'Male' | 'Female' {
  if (!genderStr) return 'Male';
  const normalized = genderStr.trim().toLowerCase();
  if (normalized === 'laki-laki' || normalized === 'l' || normalized === 'male') {
    return 'Male';
  }
  if (normalized === 'perempuan' || normalized === 'p' || normalized === 'female') {
    return 'Female';
  }
  return 'Male'; // Default fallback
}

export function sanitizeAthleteName(name: string | null | undefined): string {
  if (!name) return '';
  let cleaned = name.trim().toLowerCase();
  
  // Replace prefixes like:
  // - "an. ", "an.", "an "
  // - "a.n. ", "a.n.", "a.n "
  // - "a/n. ", "a/n.", "a/n "
  cleaned = cleaned.replace(/^(an\.\s*|an\s+|a\.n\.\s*|a\.n\s+|a\/n\.\s*|a\/n\s+)/g, '');
  
  // Remove dots, commas, hyphens, and multiple whitespaces to ensure standard spacing
  cleaned = cleaned.replace(/[\.,\-]/g, '').replace(/\s+/g, ' ').trim();
  
  return cleaned;
}

export function isSameAthlete(nameA: string | null | undefined, nameB: string | null | undefined): boolean {
  if (!nameA || !nameB) return false;
  return sanitizeAthleteName(nameA) === sanitizeAthleteName(nameB);
}

export function parseTimeToMs(timeStr: string | null | undefined): number | null {
  if (!timeStr) return null;
  const cleaned = timeStr.trim().toUpperCase();
  
  // Exclude non-time placeholders
  if (cleaned === 'NS' || cleaned === 'DQ' || cleaned === 'DNF' || cleaned === 'SCR' || cleaned === 'SCRATCH') {
    return null;
  }
  
  // If there are letters other than M, or if it has invalid chars, return null.
  if (/[A-Z]/i.test(cleaned)) {
    return null;
  }
  
  const parts = cleaned.split(/[:\.]/);
  const numericParts = parts.map(p => parseInt(p) || 0);
  
  if (numericParts.length === 0) return null;
  
  let mins = 0;
  let secs = 0;
  let ms = 0;
  
  if (parts.length === 3) {
    mins = numericParts[0];
    secs = numericParts[1];
    ms = numericParts[2];
  } else if (parts.length === 2) {
    if (cleaned.includes(':')) {
      mins = numericParts[0];
      secs = numericParts[1];
      ms = 0;
    } else {
      mins = 0;
      secs = numericParts[0];
      ms = numericParts[1];
    }
  } else if (parts.length === 1) {
    mins = 0;
    secs = numericParts[0];
    ms = 0;
  }
  
  const totalMs = (mins * 60 * 1000) + (secs * 1000) + (ms * 10);
  
  if (totalMs <= 0) return null;
  
  return totalMs;
}

export function normalizeEventName(eventName: string | null | undefined): string {
  if (!eventName) return '';
  return eventName.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function mergeSwimmingEvents(...groups: Array<Array<string | null | undefined>>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const group of groups) {
    for (const raw of group) {
      if (!raw) continue;
      const trimmed = raw.trim().replace(/\s+/g, ' ');
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        result.push(trimmed);
      }
    }
  }
  return result;
}

export function formatMsToTime(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const minutes = Math.floor(clamped / 60000);
  const seconds = Math.floor((clamped % 60000) / 1000);
  const hundredths = Math.floor((clamped % 1000) / 10);
  const secStr = minutes > 0 ? String(seconds).padStart(2, '0') : String(seconds);
  const hsStr = String(hundredths).padStart(2, '0');
  return minutes > 0 ? `${minutes}:${secStr}.${hsStr}` : `${secStr}.${hsStr}`;
}

export function formatTimeDiffMs(diffMs: number): string {
  const sign = diffMs > 0 ? '+' : diffMs < 0 ? '-' : '';
  const absMs = Math.abs(Math.round(diffMs));
  const minutes = Math.floor(absMs / 60000);
  const seconds = Math.floor((absMs % 60000) / 1000);
  const hundredths = Math.floor((absMs % 1000) / 10);
  if (minutes > 0) {
    return `${sign}${minutes}:${String(seconds).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
  }
  return `${sign}${seconds}.${String(hundredths).padStart(2, '0')} dtk`;
}

export interface EntryStatusMeta {
  kind: 'recorded' | 'non_finish' | 'pending';
  label: string;
}

export function getEntryStatusMeta(time?: string | null, status?: string | null): EntryStatusMeta {
  const cleaned = (time || '').trim().toUpperCase();
  if (!cleaned) {
    if ((status || '').toLowerCase() === 'dns') {
      return { kind: 'non_finish', label: 'DNS' };
    }
    return { kind: 'pending', label: 'Belum Tercatat' };
  }
  if (['NS', 'DNS', 'DQ', 'DNF', 'SCR', 'SCRATCH'].includes(cleaned)) {
    return { kind: 'non_finish', label: cleaned === 'SCRATCH' ? 'SCR' : cleaned };
  }
  if (parseTimeToMs(cleaned) !== null) {
    return { kind: 'recorded', label: 'Tercatat' };
  }
  return { kind: 'non_finish', label: cleaned };
}
