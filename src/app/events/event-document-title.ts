/**
 * Title for the browser tab and for link previews. Previews read the title of
 * the signed-out server response, so it names only publicly listed events. The
 * browser shows the event title as soon as the app has started.
 *
 * Kept apart from the preview text because the route resolver is part of the
 * initial bundle.
 */
export const eventDocumentTitle = (
  event: { readonly linkPreview: null | object; readonly title: string },
  signedOutServerRender: boolean,
): string =>
  signedOutServerRender && !event.linkPreview ? 'Event' : event.title;
