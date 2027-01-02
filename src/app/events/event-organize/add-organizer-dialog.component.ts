import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import {
  debounce,
  disabled,
  form,
  FormField,
  maxLength,
} from '@angular/forms/signals';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatButtonModule } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { RpcForbiddenError } from '@shared/errors/rpc-errors';
import {
  type EventsOrganizerAssignmentOption,
  type EventsOrganizerCandidate,
  ORGANIZER_CANDIDATE_SEARCH_MAX_LENGTH,
  ORGANIZER_CANDIDATE_SEARCH_MIN_LENGTH,
} from '@shared/rpc-contracts/app-rpcs/events.rpcs';
import {
  injectMutation,
  injectQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';

import { AppRpc } from '../../core/effect-rpc-angular-client';
import { getErrorMessage } from '../../core/error-message';

export const organizerEventEndedMessage =
  'This event has ended, so organizers can no longer be added.';

export interface AddOrganizerDialogData {
  readonly eventId: string;
  readonly hasEnded: () => boolean;
  /** Live, so places taken meanwhile show once the overview refreshes. */
  readonly options: () => readonly EventsOrganizerAssignmentOption[];
  readonly refresh: () => void;
  readonly refreshFailed: () => boolean;
  readonly refreshing: () => boolean;
}

export interface AddOrganizerDialogResult {
  /** Full name of the person who was added. */
  readonly name: string;
}

export const organizerCandidateName = (
  candidate: Pick<EventsOrganizerCandidate, 'firstName' | 'lastName'>,
): string => `${candidate.firstName} ${candidate.lastName}`;

export const organizerOptionLabel = (
  option: Pick<EventsOrganizerAssignmentOption, 'availableSpots' | 'title'>,
): string => {
  if (option.availableSpots === 0) {
    return `${option.title} · Full`;
  }
  return `${option.title} · ${option.availableSpots} ${
    option.availableSpots === 1 ? 'place' : 'places'
  } left`;
};

const unconfirmedMessage =
  'The result could not be confirmed. Check the organizer list before trying again.';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormField,
    MatAutocompleteModule,
    MatButtonModule,
    MatDialogActions,
    MatDialogClose,
    MatDialogContent,
    MatDialogTitle,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
  ],
  selector: 'app-add-organizer-dialog',
  templateUrl: './add-organizer-dialog.component.html',
})
export class AddOrganizerDialogComponent {
  protected readonly data = inject<AddOrganizerDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef =
    inject<MatDialogRef<AddOrganizerDialogComponent, AddOrganizerDialogResult>>(
      MatDialogRef,
    );
  private readonly queryClient = inject(QueryClient);
  private readonly rpc = AppRpc.injectClient();

  // While the dialog scales in, Material measures a transformed field. Use its
  // layout width until opening finishes, then let Material handle resizing.
  protected readonly dialogOpened = signal(false);

  constructor() {
    this.data.refresh();
    this.dialogRef.afterOpened().subscribe(() => this.dialogOpened.set(true));
  }

  protected readonly ended = computed(this.data.hasEnded);
  protected readonly options = computed(this.data.options);
  protected readonly endedMessage = organizerEventEndedMessage;
  protected readonly optionLabel = organizerOptionLabel;
  protected readonly candidateName = organizerCandidateName;
  protected readonly searchMaxLength = ORGANIZER_CANDIDATE_SEARCH_MAX_LENGTH;
  protected readonly searchMinLength = ORGANIZER_CANDIDATE_SEARCH_MIN_LENGTH;

  private readonly chosenOptionId = signal<null | string>(
    (this.options().length === 1
      ? this.options()[0]
      : this.options().find((option) => option.availableSpots > 0)
    )?.registrationOptionId ?? null,
  );
  /**
   * The chosen choice, or the only one left: a lone choice is shown without a
   * selector, so it must also be the one used. Null once the chosen choice is
   * gone among several; a choice that fills disables the search.
   */
  protected readonly selectedOption = computed(() => {
    const options = this.options();
    return (
      options.find(
        (option) => option.registrationOptionId === this.chosenOptionId(),
      ) ?? (options.length === 1 ? options[0] : null)
    );
  });
  protected readonly selectedOptionId = computed(
    () => this.selectedOption()?.registrationOptionId ?? null,
  );
  protected readonly optionHasPlaces = computed(
    () => (this.selectedOption()?.availableSpots ?? 0) > 0,
  );

  protected readonly addMutation = injectMutation(() => ({
    ...this.rpc.events.addOrganizer.mutationOptions(),
    // Offline, Query would pause the write and keep the dialog stuck open.
    networkMode: 'always' as const,
  }));

  protected readonly searchModel = signal({ query: '' });
  protected readonly searchForm = form(this.searchModel, (schema) => {
    debounce(schema.query, 300);
    maxLength(schema.query, ORGANIZER_CANDIDATE_SEARCH_MAX_LENGTH);
    disabled(
      schema.query,
      () => !this.optionHasPlaces() || this.addMutation.isPending(),
    );
  });

  /** Set when a result is picked; the input then holds that person's name. */
  private readonly pickedCandidate = signal<EventsOrganizerCandidate | null>(
    null,
  );
  /** Also reject a model change that did not fire a native input event. */
  protected readonly selectedCandidate = computed(() => {
    const picked = this.pickedCandidate();
    return picked !== null &&
      this.searchForm.query().controlValue() === organizerCandidateName(picked)
      ? picked
      : null;
  });
  protected readonly typedText = computed(() =>
    this.selectedCandidate() === null
      ? this.searchForm.query().controlValue().trim()
      : '',
  );
  private readonly committedSearch = computed(() =>
    this.selectedCandidate() === null
      ? this.searchForm.query().value().trim()
      : '',
  );
  protected readonly searchSettled = computed(
    () => this.typedText() === this.committedSearch(),
  );
  protected readonly searchTooShort = computed(
    () => this.typedText().length < ORGANIZER_CANDIDATE_SEARCH_MIN_LENGTH,
  );

  protected readonly candidatesQuery = injectQuery(() => {
    const search = this.ended() ? '' : this.committedSearch();
    const registrationOptionId = this.selectedOptionId();
    return {
      ...this.rpc.events.findOrganizerCandidates.queryOptions({
        eventId: this.data.eventId,
        registrationOptionId: registrationOptionId ?? '',
        search,
      }),
      enabled:
        registrationOptionId !== null &&
        this.optionHasPlaces() &&
        search.length >= ORGANIZER_CANDIDATE_SEARCH_MIN_LENGTH &&
        search.length <= ORGANIZER_CANDIDATE_SEARCH_MAX_LENGTH,
    };
  });
  protected readonly candidates = computed<readonly EventsOrganizerCandidate[]>(
    () =>
      !this.ended() &&
      this.searchSettled() &&
      !this.searchTooShort() &&
      this.candidatesQuery.isSuccess()
        ? this.candidatesQuery.data()
        : [],
  );
  protected readonly searchLoading = computed(
    () =>
      this.optionHasPlaces() &&
      !this.searchTooShort() &&
      (!this.searchSettled() || this.candidatesQuery.isPending()) &&
      !this.candidatesQuery.isError(),
  );
  protected readonly searchFailed = computed(
    () =>
      this.optionHasPlaces() &&
      !this.searchTooShort() &&
      this.searchSettled() &&
      this.candidatesQuery.isError(),
  );
  protected readonly noMatch = computed(
    () =>
      this.selectedCandidate() === null &&
      !this.searchTooShort() &&
      this.searchSettled() &&
      this.candidatesQuery.isSuccess() &&
      this.candidatesQuery.data().length === 0,
  );

  protected readonly errorMessage = computed(() => {
    const error = this.addMutation.error();
    if (error === null) {
      return '';
    }
    if (error instanceof RpcForbiddenError) {
      return 'You cannot add organizers to this event.';
    }
    return getErrorMessage(error, unconfirmedMessage, [
      'EventRegistrationConflictError',
      'EventRegistrationNotFoundError',
    ]);
  });
  protected readonly canSubmit = computed(
    () =>
      !this.ended() &&
      !this.data.refreshing() &&
      this.selectedOption() !== null &&
      this.optionHasPlaces() &&
      this.selectedCandidate() !== null &&
      !this.selectedCandidate()?.alreadySignedUp &&
      !this.addMutation.isPending(),
  );

  protected chooseOption(registrationOptionId: string): void {
    if (this.addMutation.isPending()) {
      return;
    }
    this.chosenOptionId.set(registrationOptionId);
    this.pickedCandidate.set(null);
    this.searchForm.query().reset('');
    this.addMutation.reset();
  }

  protected clearCandidate(): void {
    this.pickedCandidate.set(null);
  }

  protected pickCandidate(candidateId: string): void {
    if (this.addMutation.isPending() || this.data.hasEnded()) return;
    // Material writes the picked id into the input before this runs, so the
    // settled-text guard in candidates() can't be used here.
    const candidate = this.candidatesQuery.isSuccess()
      ? this.candidatesQuery.data().find((entry) => entry.id === candidateId)
      : undefined;
    if (candidate && !candidate.alreadySignedUp) {
      this.pickedCandidate.set(candidate);
      // Reset the buffered ID even when the name matches the last search.
      this.searchForm.query().reset(organizerCandidateName(candidate));
      this.addMutation.reset();
    }
  }

  protected submit(): void {
    const candidate = this.selectedCandidate();
    const registrationOptionId = this.selectedOptionId();
    if (
      this.data.hasEnded() ||
      !this.canSubmit() ||
      candidate === null ||
      registrationOptionId === null
    ) {
      return;
    }
    this.dialogRef.disableClose = true;
    this.addMutation.mutate(
      {
        eventId: this.data.eventId,
        registrationOptionId,
        userId: candidate.id,
      },
      {
        onError: () => {
          this.dialogRef.disableClose = false;
          // The places or the team changed meanwhile, or the outcome is
          // unknown: the list behind the dialog must show the current state.
          void this.queryClient.invalidateQueries({
            exact: true,
            queryKey: this.rpc.events.getOrganizeOverview.queryKey({
              eventId: this.data.eventId,
            }),
          });
        },
        onSuccess: () => {
          this.dialogRef.disableClose = false;
          this.dialogRef.close({ name: organizerCandidateName(candidate) });
        },
      },
    );
  }
}
