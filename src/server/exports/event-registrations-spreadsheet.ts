export interface EventRegistrationsSpreadsheetOption {
  id: string;
  organizingRegistration: boolean;
  title: string;
}

export interface EventRegistrationsSpreadsheetQuestion {
  id: string;
  registrationOptionId: string;
  sortOrder: number;
  title: string;
}

export interface EventRegistrationsSpreadsheetRegistration {
  answers: readonly { answer: string; questionId: string }[];
  checkedInGuestCount: number;
  checkInTime: Date | null;
  email: string;
  firstName: string;
  guestCount: number;
  lastName: string;
  registrationOptionId: string;
  status: 'CONFIRMED' | 'PENDING';
}

const statusLabels = {
  CONFIRMED: 'Confirmed',
  PENDING: 'Pending',
} as const satisfies Record<
  EventRegistrationsSpreadsheetRegistration['status'],
  string
>;

const yesNo = (value: boolean) => (value ? 'Yes' : 'No');

/** Organizer options first, then by title; id keeps equal titles stable. */
const compareOptions = (
  a: EventRegistrationsSpreadsheetOption,
  b: EventRegistrationsSpreadsheetOption,
) => {
  if (a.organizingRegistration !== b.organizingRegistration) {
    return a.organizingRegistration ? -1 : 1;
  }
  return a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
};

/** Formats an instant as `YYYY-MM-DD HH:mm` in the given IANA time zone. */
export const formatCheckInTime = (instant: Date, timeZone: string): string => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    minute: '2-digit',
    month: '2-digit',
    timeZone,
    year: 'numeric',
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((candidate) => candidate.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
};

/**
 * Header row plus one row per registration. Question columns follow the fixed
 * columns, one per registration question of the event.
 */
export const buildEventRegistrationsSpreadsheetRows = ({
  options,
  questions,
  registrations,
  timeZone,
}: {
  options: readonly EventRegistrationsSpreadsheetOption[];
  questions: readonly EventRegistrationsSpreadsheetQuestion[];
  registrations: readonly EventRegistrationsSpreadsheetRegistration[];
  timeZone: string;
}): (number | string)[][] => {
  const sortedOptions = options.toSorted(compareOptions);
  const optionById = new Map(options.map((option) => [option.id, option]));
  const optionRank = new Map(
    sortedOptions.map((option, index) => [option.id, index]),
  );
  const rankOf = (optionId: string) =>
    optionRank.get(optionId) ?? Number.MAX_SAFE_INTEGER;

  const sortedQuestions = questions.toSorted(
    (a, b) =>
      rankOf(a.registrationOptionId) - rankOf(b.registrationOptionId) ||
      a.sortOrder - b.sortOrder ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id),
  );
  const titleCounts = new Map<string, number>();
  for (const question of sortedQuestions) {
    titleCounts.set(question.title, (titleCounts.get(question.title) ?? 0) + 1);
  }

  const sortedRegistrations = registrations.toSorted(
    (a, b) =>
      rankOf(a.registrationOptionId) - rankOf(b.registrationOptionId) ||
      a.lastName.localeCompare(b.lastName) ||
      a.firstName.localeCompare(b.firstName),
  );

  const header = [
    'First name',
    'Last name',
    'Email',
    'Registration option',
    'Organizer',
    'Status',
    'Checked in',
    'Check-in time',
    'Guests booked',
    'Guests checked in',
  ];
  const fixedHeaders = new Set(header);
  const usedHeaders = new Set(fixedHeaders);
  for (const question of sortedQuestions) {
    const optionTitle = optionById.get(question.registrationOptionId)?.title;
    const needsOptionTitle =
      fixedHeaders.has(question.title) ||
      (titleCounts.get(question.title) ?? 0) > 1;
    const base =
      needsOptionTitle && optionTitle
        ? `${question.title} (${optionTitle})`
        : question.title;
    let label = base;
    let suffix = 2;
    while (usedHeaders.has(label)) {
      label = `${base} (${suffix})`;
      suffix += 1;
    }
    usedHeaders.add(label);
    header.push(label);
  }

  const rows = sortedRegistrations.map((registration) => {
    const option = optionById.get(registration.registrationOptionId);
    const answersByQuestion = new Map(
      registration.answers.map((entry) => [entry.questionId, entry.answer]),
    );
    return [
      registration.firstName,
      registration.lastName,
      registration.email,
      option?.title ?? '',
      yesNo(option?.organizingRegistration ?? false),
      statusLabels[registration.status],
      yesNo(registration.checkInTime !== null),
      registration.checkInTime
        ? formatCheckInTime(registration.checkInTime, timeZone)
        : '',
      registration.guestCount,
      registration.checkedInGuestCount,
      ...sortedQuestions.map(
        (question) => answersByQuestion.get(question.id) ?? '',
      ),
    ];
  });

  return [header, ...rows];
};

/** Lowercase ASCII slug for the plain `filename=` parameter. */
export const slugifyFileName = (value: string): string => {
  const slug = value
    .normalize('NFKD')
    .replaceAll(/\p{M}+/gu, '')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-+|-+$/gu, '');
  return slug.length > 0 ? slug : 'event';
};

/** `Content-Disposition` value for the registrations download of an event. */
export const registrationsContentDisposition = (
  eventTitle: string,
  includeRegistrationAnswers = false,
): string => {
  const suffix = includeRegistrationAnswers
    ? 'registrations-with-answers.xlsx'
    : 'registrations.xlsx';
  // Fit a single filename component and reserve space for the suffix.
  const maxStemBytes = 255 - suffix.length - 1;
  const stemBytes = new Uint8Array(maxStemBytes);
  const { written } = new TextEncoder().encodeInto(
    eventTitle.trim(),
    stemBytes,
  );
  const stem =
    new TextDecoder().decode(stemBytes.subarray(0, written)).trimEnd() ||
    'event';
  const asciiStem = slugifyFileName(stem)
    .slice(0, maxStemBytes)
    .replace(/-+$/u, '');
  const asciiName = `${asciiStem}-${suffix}`;
  const encodedName = encodeURIComponent(`${stem}-${suffix}`).replaceAll(
    /['()*]/gu,
    (character) =>
      `%${(character.codePointAt(0) ?? 0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedName}`;
};
