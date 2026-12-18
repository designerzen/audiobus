/**
 * Composer inputs announce what they play here: each phrase as it is composed, each note as it
 * is dispatched, and when they start and stop. Outputs that follow the song rather than only
 * its notes (lyrics, for one) listen here, and use the `source` to follow the composer whose
 * notes reach them (commands carry it as `from`).
 *
 * Events keep the composer's own names (COMPOSER_PHRASE, COMPOSER_NOTE, COMPOSER_STATE_CHANGE
 * from audiobus-input-composer); their detail is a ComposerBusDetail.
 */
export interface ComposerBusDetail<T = unknown> {
	/** The composer input's uuid, as its commands carry it in `from`. */
	source: string
	detail: T
}

export const composerBus = new EventTarget()

export function announceComposer<T>(type: string, source: string, detail: T): void {
	composerBus.dispatchEvent(
		new CustomEvent<ComposerBusDetail<T>>(type, { detail: { source, detail } })
	)
}