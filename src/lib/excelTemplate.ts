import * as XLSX from 'xlsx';
import { AthleteData, Competition, CompetitionEntry, SWIMMING_EVENTS } from '../types';
import { getKelompokUmur, isSameAthlete, normalizeEventName, normalizeGender, sanitizeAthleteName } from './athleteUtils';

interface ExportTemplateOptions {
  competition: Competition;
  entries: CompetitionEntry[];
  athletes: AthleteData[];
  availableEvents: string[];
}

function sanitizeFilename(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'event'
  );
}

function genderLabel(gender?: string): string {
  if (!gender) return '';
  return normalizeGender(gender) === 'Female' ? 'P' : 'L';
}

export function downloadCompetitionExcelTemplate({
  competition,
  entries,
  athletes,
  availableEvents,
}: ExportTemplateOptions): string {
  const wb = XLSX.utils.book_new();
  const defaultEventSet = new Set(SWIMMING_EVENTS.map(ev => normalizeEventName(ev)));

  // Group existing entries by athlete so each row represents 1 athlete with all their nomor gaya
  const athleteGroups = new Map<
    string,
    {
      name: string;
      gender: string;
      birthDate: string;
      ku: string;
      school: string;
      whatsappParent: string;
      events: string[];
      seedTimes: string[];
    }
  >();

  entries.forEach(entry => {
    const matched = athletes.find(a => isSameAthlete(a.fullName, entry.athleteName));
    const displayName = matched?.fullName || entry.athleteName;
    const key = sanitizeAthleteName(displayName) || displayName.toLowerCase();

    if (!athleteGroups.has(key)) {
      athleteGroups.set(key, {
        name: displayName,
        gender: matched?.gender || entry.gender || '',
        birthDate: matched?.birthDate || '',
        ku: matched?.birthDate ? getKelompokUmur(matched.birthDate) : (entry.ku || ''),
        school: matched?.school || '',
        whatsappParent: matched?.whatsappParent || '',
        events: [],
        seedTimes: [],
      });
    }

    const group = athleteGroups.get(key)!;
    const evName = (entry.eventName || '').trim();
    if (evName && !group.events.some(e => normalizeEventName(e) === normalizeEventName(evName))) {
      group.events.push(evName);
    }
    if (entry.time && entry.time.trim()) {
      group.seedTimes.push(`${evName}: ${entry.time.trim()}`);
    }
  });

  const sortedGroups = Array.from(athleteGroups.values()).sort((a, b) =>
    a.name.localeCompare(b.name, 'id')
  );

  // At least 4 event columns; expand dynamically if any athlete has more
  const maxEvents = Math.max(4, ...sortedGroups.map(g => g.events.length));
  const eventHeaders = Array.from({ length: maxEvents }, (_, i) => `Nomor Gaya ${i + 1}`);

  const headerRow = [
    'No',
    'Nama Lengkap Atlet',
    'L/P',
    'Tanggal Lahir',
    'KU',
    'Asal Sekolah',
    ...eventHeaders,
    'Seed Time / Catatan',
    'No. WA Orang Tua',
  ];

  const sheetRows: (string | number)[][] = [
    [`TEMPLATE PENDAFTARAN ATLET - ${(competition.name || 'EVENT RENANG').toUpperCase()}`],
    ['Tanggal Event', competition.date || '-', '', 'Klub', 'Acharya Swimming Club'],
    ['Lokasi', competition.location || '-', '', 'Status', sortedGroups.length > 0 ? `${sortedGroups.length} Atlet Terdaftar` : 'Template Kosong'],
    ['Petunjuk', 'Isi data atlet di bawah ini. Pilihan nama nomor gaya dapat dilihat pada sheet "Daftar Nomor Gaya".'],
    [],
    headerRow,
  ];

  // Add pre-filled rows if competition already has entries
  sortedGroups.forEach((g, idx) => {
    const paddedEvents = Array.from({ length: maxEvents }, (_, i) => g.events[i] || '');
    sheetRows.push([
      idx + 1,
      g.name,
      genderLabel(g.gender),
      g.birthDate,
      g.ku ? `KU ${g.ku}` : '',
      g.school,
      ...paddedEvents,
      g.seedTimes.join(' | '),
      g.whatsappParent,
    ]);
  });

  // Add blank numbered rows for manual registration (25 if empty, 10 extra if pre-filled)
  const extraBlankRows = sortedGroups.length > 0 ? 10 : 25;
  for (let i = 0; i < extraBlankRows; i++) {
    const rowNumber = sortedGroups.length + i + 1;
    sheetRows.push([
      rowNumber,
      '',
      '',
      '',
      '',
      '',
      ...Array.from({ length: maxEvents }, () => ''),
      '',
      '',
    ]);
  }

  const wsForm = XLSX.utils.aoa_to_sheet(sheetRows);
  const lastColIdx = headerRow.length - 1;
  wsForm['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: lastColIdx } },
    { s: { r: 3, c: 1 }, e: { r: 3, c: lastColIdx } },
  ];
  wsForm['!cols'] = [
    { wch: 5 },  // No
    { wch: 28 }, // Nama Lengkap
    { wch: 6 },  // L/P
    { wch: 15 }, // Tanggal Lahir
    { wch: 10 }, // KU
    { wch: 24 }, // Asal Sekolah
    ...Array.from({ length: maxEvents }, () => ({ wch: 22 })),
    { wch: 28 }, // Seed Time / Catatan
    { wch: 18 }, // No WA Ortu
  ];

  // Add AutoFilter on the main table header row (row index 5 -> Excel row 6)
  wsForm['!autofilter'] = {
    ref: XLSX.utils.encode_range({
      s: { r: 5, c: 0 },
      e: { r: sheetRows.length - 1, c: lastColIdx },
    }),
  };

  XLSX.utils.book_append_sheet(wb, wsForm, 'Form Pendaftaran');

  // Sheet 2: Daftar Nomor Gaya (reference list including custom events)
  const eventRows: (string | number)[][] = [
    ['DAFTAR NOMOR GAYA YANG TERSEDIA'],
    ['Salin nama nomor gaya persis seperti di bawah ke kolom Nomor Gaya pada sheet "Form Pendaftaran".'],
    [],
    ['No', 'Nama Nomor Gaya', 'Kategori'],
    ...availableEvents.map((ev, idx) => [
      idx + 1,
      ev,
      defaultEventSet.has(normalizeEventName(ev)) ? 'Standar' : 'Custom',
    ]),
  ];
  const wsEvents = XLSX.utils.aoa_to_sheet(eventRows);
  wsEvents['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 2 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: 2 } },
  ];
  wsEvents['!cols'] = [{ wch: 6 }, { wch: 32 }, { wch: 14 }];
  XLSX.utils.book_append_sheet(wb, wsEvents, 'Daftar Nomor Gaya');

  // Sheet 3: Master Data Atlet Klub (reference for easy copy-paste)
  const validAthletes = athletes
    .filter(a => a.fullName && a.fullName.trim().length > 0)
    .sort((a, b) => a.fullName.localeCompare(b.fullName, 'id'));

  if (validAthletes.length > 0) {
    const athleteRows: (string | number)[][] = [
      ['DAFTAR ATLET ACHARYA SWIMMING CLUB (REFERENSI)'],
      ['Gunakan daftar ini untuk menyalin data atlet ke sheet "Form Pendaftaran".'],
      [],
      ['No', 'Nama Lengkap Atlet', 'L/P', 'Tanggal Lahir', 'KU', 'Asal Sekolah', 'No. WA Orang Tua'],
      ...validAthletes.map((a, idx) => [
        idx + 1,
        a.fullName.trim(),
        a.gender ? genderLabel(a.gender) : '',
        a.birthDate || '',
        a.birthDate ? `KU ${getKelompokUmur(a.birthDate)}` : '',
        a.school || '',
        a.whatsappParent || '',
      ]),
    ];
    const wsAthletes = XLSX.utils.aoa_to_sheet(athleteRows);
    wsAthletes['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 6 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: 6 } },
    ];
    wsAthletes['!cols'] = [
      { wch: 5 },
      { wch: 30 },
      { wch: 6 },
      { wch: 15 },
      { wch: 10 },
      { wch: 24 },
      { wch: 18 },
    ];
    XLSX.utils.book_append_sheet(wb, wsAthletes, 'Daftar Atlet Klub');
  }

  const fileName = `template-pendaftaran-${sanitizeFilename(competition.name)}.xlsx`;
  XLSX.writeFile(wb, fileName);
  return fileName;
}

export interface ParsedImportEntry {
  athleteName: string;
  athleteId: string;
  gender: 'Male' | 'Female';
  ku: string;
  eventName: string;
  time?: string;
  isDuplicate: boolean;
  isNewCustomEvent: boolean;
  matchedMaster: boolean;
}

export interface ParsedTemplateResult {
  fileName: string;
  entries: ParsedImportEntry[];
  skippedRowsCount: number;
  newCustomEvents: string[];
  sheetName: string;
}

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_IMPORT_ENTRIES = 500;

function parseKuValue(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/^KU[\s\-]*/i, '');
  if (!cleaned) return '10';
  if (cleaned.includes('SENIOR') || cleaned.includes('17')) return 'Senior';
  const match = cleaned.match(/\d+/);
  if (match) return match[0];
  return '10';
}

function parseSeedTimes(raw: string, rowEvents: string[]): Map<string, string> {
  const result = new Map<string, string>();
  const trimmed = raw.trim();
  if (!trimmed) return result;

  if (trimmed.includes(':')) {
    const segments = trimmed.split(/\s*\|\s*|\s*;\s*/).filter(Boolean);
    let matchedAnyPair = false;
    segments.forEach(seg => {
      const colonIdx = seg.indexOf(':');
      if (colonIdx > 0) {
        const left = seg.slice(0, colonIdx).trim();
        const right = seg.slice(colonIdx + 1).trim();
        // Distinguish "25M gaya bebas: 00:25.10" from a bare time "00:25.10"
        if (/[a-zA-Z]/.test(left) && right) {
          matchedAnyPair = true;
          result.set(normalizeEventName(left), right);
        }
      }
    });
    if (matchedAnyPair) return result;
  }

  // Fallback: single bare time (or status like NS/DNS/DQ) when row has 1 event
  if (rowEvents.length === 1 && (/^\d{1,2}(:\d{1,2})?(\.\d{1,2})?$/.test(trimmed) || /^(NS|DNS|DQ|DNF|SCR)$/i.test(trimmed))) {
    result.set(normalizeEventName(rowEvents[0]), trimmed.toUpperCase() === trimmed ? trimmed : trimmed);
  }
  return result;
}

export async function parseCompetitionExcelTemplate(
  file: File,
  athletes: AthleteData[],
  existingEntries: CompetitionEntry[],
  availableEvents: string[]
): Promise<ParsedTemplateResult> {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('Ukuran file maksimal 5 MB.');
  }

  const lowerName = file.name.toLowerCase();
  if (!lowerName.endsWith('.xlsx') && !lowerName.endsWith('.xls') && !lowerName.endsWith('.csv')) {
    throw new Error('Format file harus .xlsx, .xls, atau .csv.');
  }

  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  if (!workbook.SheetNames.length) {
    throw new Error('File Excel tidak memiliki sheet yang dapat dibaca.');
  }

  const targetSheetName =
    workbook.SheetNames.find(name => name.toLowerCase().includes('form pendaftaran')) ||
    workbook.SheetNames.find(name => name.toLowerCase().includes('pendaftaran')) ||
    workbook.SheetNames[0];

  const sheet = workbook.Sheets[targetSheetName];
  const rows = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: '' });

  const normalizeHeader = (value: unknown) =>
    String(value ?? '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');

  const isNameHeader = (h: string) =>
    h.length > 0 &&
    h.length <= 40 &&
    (h.includes('nama lengkap') ||
      h.includes('nama atlet') ||
      h === 'nama' ||
      h === 'athlete' ||
      h === 'atlet');

  const isEventHeader = (h: string) =>
    h.length > 0 &&
    h.length <= 40 &&
    !h.includes('petunjuk') &&
    !h.includes('daftar') &&
    !h.includes('tanggal') &&
    (h.includes('nomor gaya') ||
      h.includes('nomor lomba') ||
      h === 'event' ||
      h.startsWith('event ') ||
      h.startsWith('nomor ') ||
      h === 'gaya' ||
      h.startsWith('gaya '));

  // Locate header row within the first 20 rows using the exact column matchers
  let headerRowIdx = -1;
  for (let r = 0; r < Math.min(20, rows.length); r++) {
    const cells = (rows[r] || []).map(normalizeHeader);
    if (cells[0] === 'petunjuk') continue;
    const foundName = cells.findIndex(isNameHeader);
    const foundEvent = cells.findIndex(isEventHeader);
    if (foundName !== -1 && foundEvent !== -1) {
      headerRowIdx = r;
      break;
    }
  }

  if (headerRowIdx === -1) {
    throw new Error('Header tabel tidak ditemukan. Gunakan format Template Excel dari aplikasi (kolom "Nama Lengkap Atlet" dan "Nomor Gaya").');
  }

  const headers = (rows[headerRowIdx] || []).map(normalizeHeader);
  const nameColIdx = headers.findIndex(isNameHeader);
  const genderColIdx = headers.findIndex(h => h === 'l/p' || h.includes('gender') || h.includes('kelamin'));
  const kuColIdx = headers.findIndex(h => h === 'ku' || h.includes('kelompok umur'));
  const seedTimeColIdx = headers.findIndex(h => h.includes('seed time') || h.includes('catatan waktu') || h === 'waktu' || h.includes('catatan'));
  const eventColIndices = headers
    .map((h, idx) => ({ h, idx }))
    .filter(({ h }) => isEventHeader(h))
    .map(({ idx }) => idx);

  if (nameColIdx === -1 || eventColIndices.length === 0) {
    throw new Error('Kolom "Nama Lengkap Atlet" atau "Nomor Gaya" tidak ditemukan.');
  }

  const availableByNorm = new Map<string, string>();
  availableEvents.forEach(ev => {
    availableByNorm.set(normalizeEventName(ev), ev);
  });

  const existingPairKeys = new Set<string>();
  existingEntries.forEach(e => {
    existingPairKeys.add(`${sanitizeAthleteName(e.athleteName)}::${normalizeEventName(e.eventName)}`);
  });

  const seenInFile = new Set<string>();
  const newCustomEventMap = new Map<string, string>();
  const parsedEntries: ParsedImportEntry[] = [];
  let skippedRowsCount = 0;

  for (let r = headerRowIdx + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const rawName = String(row[nameColIdx] ?? '').trim().replace(/\s+/g, ' ');
    if (!rawName) continue;

    const rawEvents: string[] = [];
    eventColIndices.forEach(colIdx => {
      const cellVal = String(row[colIdx] ?? '').trim();
      if (!cellVal) return;
      cellVal
        .split(/\s*[,;]\s*/)
        .map(s => s.trim().replace(/\s+/g, ' '))
        .filter(Boolean)
        .forEach(ev => rawEvents.push(ev));
    });

    if (rawEvents.length === 0) {
      skippedRowsCount += 1;
      continue;
    }

    const matchedAthlete = athletes.find(a => isSameAthlete(a.fullName, rawName));
    const finalName = (matchedAthlete?.fullName || rawName).slice(0, 200);
    const athleteId = matchedAthlete?.id || '';

    const rawGender = genderColIdx >= 0 ? String(row[genderColIdx] ?? '').trim() : '';
    const gender = matchedAthlete?.gender
      ? normalizeGender(matchedAthlete.gender)
      : normalizeGender(rawGender);

    const rawKu = kuColIdx >= 0 ? String(row[kuColIdx] ?? '').trim() : '';
    const ku = matchedAthlete?.birthDate
      ? getKelompokUmur(matchedAthlete.birthDate)
      : parseKuValue(rawKu);

    const rawSeedTime = seedTimeColIdx >= 0 ? String(row[seedTimeColIdx] ?? '').trim() : '';
    const seedTimeMap = parseSeedTimes(rawSeedTime, rawEvents);

    for (const rawEv of rawEvents) {
      if (parsedEntries.length >= MAX_IMPORT_ENTRIES) {
        throw new Error(`Maksimal ${MAX_IMPORT_ENTRIES} entri dalam satu kali upload.`);
      }

      const normEv = normalizeEventName(rawEv);
      const canonicalEvent = availableByNorm.get(normEv) || rawEv.slice(0, 100);
      const isNewCustomEvent = !availableByNorm.has(normEv);
      if (isNewCustomEvent && !newCustomEventMap.has(normEv)) {
        newCustomEventMap.set(normEv, canonicalEvent);
      }

      const pairKey = `${sanitizeAthleteName(finalName)}::${normEv}`;
      const isDuplicate = existingPairKeys.has(pairKey) || seenInFile.has(pairKey);
      seenInFile.add(pairKey);

      const maybeTime = seedTimeMap.get(normEv);

      parsedEntries.push({
        athleteName: finalName,
        athleteId,
        gender,
        ku,
        eventName: canonicalEvent,
        time: maybeTime || undefined,
        isDuplicate,
        isNewCustomEvent,
        matchedMaster: Boolean(matchedAthlete),
      });
    }
  }

  if (parsedEntries.length === 0) {
    throw new Error('Tidak ada baris atlet dengan nomor gaya yang terisi di file tersebut.');
  }

  return {
    fileName: file.name,
    entries: parsedEntries,
    skippedRowsCount,
    newCustomEvents: Array.from(newCustomEventMap.values()),
    sheetName: targetSheetName,
  };
}

