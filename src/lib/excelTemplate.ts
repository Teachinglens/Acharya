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
