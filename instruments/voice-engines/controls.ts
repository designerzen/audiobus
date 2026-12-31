export interface VoiceControlPersonLike {
	gainNode?: { gain: { value: number } } | null
	trimNode?: { gain: { value: number } } | null
	stereoNode?: { pan: { value: number } } | null
}

export interface VoiceControlHandleLike {
	volume?: number
	options?: { voicePerson?: VoiceControlPersonLike }
}

export interface VoiceControlWatcher {
	sync(force?: boolean): void
	destroy(): void
}

type SampleFn = (gain: number, pan: number, force?: boolean) => void

interface ContextRegistry {
	groups: Map<VoiceControlPersonLike | undefined, Set<SampleFn>>
	frame: number | undefined
}

const contexts = new WeakMap<BaseAudioContext, ContextRegistry>()

/**
 * One animation callback per AudioContext that polls Person AudioParams
 * (which may be written directly by gesture/automation code) and notifies only on changes.
 */
export const watchVoiceControls = (
	context: BaseAudioContext,
	handle: VoiceControlHandleLike,
	update: (expression: number, pan: number) => void
): VoiceControlWatcher => {
	let registry = contexts.get(context)
	if (!registry) {
		registry = { groups: new Map(), frame: undefined }
		contexts.set(context, registry)
	}
	const person = handle.options?.voicePerson
	let group = registry.groups.get(person)
	if (!group) {
		group = new Set()
		registry.groups.set(person, group)
	}

	let previousExpression: number | undefined
	let previousPan: number | undefined
	let destroyed = false

	const sample: SampleFn = (gain, pan, force = false) => {
		const expression = gain * (handle.volume ?? 1)
		if (!force && expression === previousExpression && pan === previousPan) {
			return
		}
		previousExpression = expression
		previousPan = pan
		update(expression, pan)
	}

	const sync = (force = false) => {
		if (destroyed) {
			return
		}
		sample(
			(person?.gainNode?.gain.value ?? 1) * (person?.trimNode?.gain.value ?? 1),
			person?.stereoNode?.pan.value ?? 0,
			force
		)
	}

	group.add(sample)

	const schedule = () => {
		if (
			registry!.frame === undefined &&
			registry!.groups.size &&
			typeof requestAnimationFrame === "function"
		) {
			registry!.frame = requestAnimationFrame(tick)
		}
	}

	const tick = () => {
		registry!.frame = undefined
		for (const [trackedPerson, subscriptions] of registry!.groups) {
			const gain =
				(trackedPerson?.gainNode?.gain.value ?? 1) *
				(trackedPerson?.trimNode?.gain.value ?? 1)
			const pan = trackedPerson?.stereoNode?.pan.value ?? 0
			for (const subscription of subscriptions) {
				subscription(gain, pan)
			}
		}
		schedule()
	}

	sync()
	schedule()

	return {
		sync,
		destroy() {
			if (destroyed) {
				return
			}
			destroyed = true
			group!.delete(sample)
			if (!group!.size) {
				registry!.groups.delete(person)
			}
			if (
				!registry!.groups.size &&
				registry!.frame !== undefined &&
				typeof cancelAnimationFrame === "function"
			) {
				cancelAnimationFrame(registry!.frame)
				registry!.frame = undefined
			}
		}
	}
}
