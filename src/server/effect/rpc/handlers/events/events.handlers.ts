import type { AppRpcHandlers } from '../shared/handler-types';

import { eventRegistrationAnswerHandlers } from './event-registration-answers.handlers';
import { eventLifecycleHandlers } from './events-lifecycle.handlers';
import { eventQueryHandlers } from './events-query.handlers';
import { eventRegistrationHandlers } from './events-registration.handlers';
import { eventReviewHandlers } from './events-review.handlers';

export const eventHandlers = {
  ...eventQueryHandlers,
  ...eventRegistrationHandlers,
  ...eventLifecycleHandlers,
  ...eventReviewHandlers,
  ...eventRegistrationAnswerHandlers,
} satisfies Partial<AppRpcHandlers>;
