(() => {
  // node_modules/@openchamber/sdk/dist/api-version.js
  var OPENCHAMBER_SDK_CHANNEL = "openchamber.sdk";
  var OPENCHAMBER_SDK_API_VERSION = 1;
  // node_modules/@openchamber/sdk/dist/scrollbar-style.js
  var GUEST_SCROLLING_ATTRIBUTE = "data-oc-scrolling";
  var GUEST_SCROLLBAR_CSS = `
:root {
  /* Quiet at rest like the app's own thumbs; hover gives a clear grab target. */
  --oc-scrollbar-thumb: color-mix(in srgb, var(--oc-muted, currentColor) 18%, transparent);
  --oc-scrollbar-thumb-hover: color-mix(in srgb, var(--oc-muted, currentColor) 36%, transparent);
  scrollbar-gutter: stable;
}
* {
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
:hover, [${GUEST_SCROLLING_ATTRIBUTE}] {
  scrollbar-color: var(--oc-scrollbar-thumb) transparent;
}
/* Chromium's standard scrollbar properties otherwise override its pseudo-elements. */
@supports selector(::-webkit-scrollbar) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-width: auto; scrollbar-color: auto; }
  ::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
    min-width: 24px;
    min-height: 24px;
  }
  :hover::-webkit-scrollbar-thumb, [${GUEST_SCROLLING_ATTRIBUTE}]::-webkit-scrollbar-thumb { background: var(--oc-scrollbar-thumb); }
  ::-webkit-scrollbar-thumb:hover { background: var(--oc-scrollbar-thumb-hover); }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
}
@media (forced-colors: active) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-color: auto; }
  ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-thumb:hover { background: CanvasText; }
}
`;
  function installGuestScrollbarActivity(doc) {
    const root = doc.documentElement;
    if (root.hasAttribute("data-oc-scrollbar-activity"))
      return;
    root.setAttribute("data-oc-scrollbar-activity", "");
    const timers = new WeakMap;
    doc.addEventListener("scroll", (event) => {
      const target = event.target === doc ? root : event.target;
      if (!(target instanceof Element))
        return;
      if (!target.hasAttribute("data-oc-scrolling"))
        target.setAttribute("data-oc-scrolling", "");
      const pending = timers.get(target);
      if (pending !== undefined)
        clearTimeout(pending);
      timers.set(target, setTimeout(() => {
        timers.delete(target);
        target.removeAttribute("data-oc-scrolling");
      }, 1000));
    }, { capture: true, passive: true });
  }
  var GUEST_SCROLLBAR_SCRIPT = `(${installGuestScrollbarActivity.toString()})(document);`;
  // node_modules/@openchamber/sdk/dist/workspace.js
  var GUEST_STORAGE_KEY_MAX = 128;
  var GUEST_STORAGE_VALUE_BYTES = 65536;
  // node_modules/@openchamber/sdk/dist/shells.js
  var GUEST_SHELL_ID_MAX = 128;
  var GUEST_SHELL_OUTPUT_TAIL_MAX = 65536;
  // node_modules/@openchamber/sdk/dist/knowledge.js
  var GUEST_KNOWLEDGE_ID_MAX = 1024;
  // node_modules/@openchamber/sdk/dist/workflows.js
  var GUEST_WORKFLOW_ID_MAX = 1024;
  // node_modules/@openchamber/sdk/dist/host-errors.js
  class HostRequestError extends Error {
    code;
    constructor(code, message) {
      super(message);
      this.name = "HostRequestError";
      this.code = code;
    }
  }
  var requireIdentity = (value, maximum = 1024) => {
    if (!value.trim() || value.length > maximum)
      throw new HostRequestError("HOST_REJECTED", `Identity must contain 1 to ${maximum} characters.`);
  };

  // node_modules/@openchamber/sdk/dist/microphone.js
  var GUEST_MICROPHONE_SAMPLE_RATE_MIN = 8000;
  var GUEST_MICROPHONE_SAMPLE_RATE_MAX = 192000;
  var GUEST_MICROPHONE_OPEN_TIMEOUT_MS = 120000;
  var createSampleQueue = (capacity) => {
    const chunks = [];
    let offset = 0;
    let queued = 0;
    return {
      push: (samples) => {
        chunks.push(samples);
        queued += samples.length;
        while (queued - offset > capacity && chunks.length > 1) {
          const dropped = chunks.shift();
          queued -= dropped?.length ?? 0;
          offset = 0;
        }
      },
      pull: (out) => {
        let written = 0;
        while (written < out.length && chunks.length > 0) {
          const head = chunks[0];
          const count = Math.min(out.length - written, head.length - offset);
          out.set(head.subarray(offset, offset + count), written);
          written += count;
          offset += count;
          if (offset >= head.length) {
            chunks.shift();
            queued -= head.length;
            offset = 0;
          }
        }
        out.fill(0, written);
      },
      clear: () => {
        chunks.length = 0;
        offset = 0;
        queued = 0;
      }
    };
  };
  var createGuestMicrophoneHost = ({ isEnabled, envelope, nextId, send, postClose }) => {
    let microphone = null;
    const open = async () => {
      if (microphone)
        throw new HostRequestError("HOST_REJECTED", "The microphone is already open in this frame.");
      if (!isEnabled()) {
        throw new HostRequestError("UNSUPPORTED", "This OpenChamber cannot share the microphone with extensions.");
      }
      const AudioContextCtor = globalThis.AudioContext;
      if (!(AudioContextCtor instanceof Function))
        throw new HostRequestError("UNSUPPORTED", "This frame has no Web Audio.");
      const context = new AudioContextCtor;
      if (context.sampleRate < GUEST_MICROPHONE_SAMPLE_RATE_MIN || context.sampleRate > GUEST_MICROPHONE_SAMPLE_RATE_MAX) {
        context.close().catch(() => {
          return;
        });
        throw new HostRequestError("UNSUPPORTED", `Audio at ${context.sampleRate} Hz is not supported.`);
      }
      const resumed = context.state === "suspended" ? context.resume().catch(() => {
        return;
      }) : undefined;
      const queue = createSampleQueue(Math.round(context.sampleRate / 4));
      const processor = context.createScriptProcessor(1024, 1, 1);
      processor.onaudioprocess = (event) => queue.pull(event.outputBuffer.getChannelData(0));
      const destination = context.createMediaStreamDestination();
      processor.connect(destination);
      const endedListeners = new Set;
      const open = {
        queue,
        endedListeners,
        release: () => {
          processor.onaudioprocess = null;
          processor.disconnect();
          queue.clear();
          for (const track of destination.stream.getTracks())
            track.stop();
          context.close().catch(() => {
            return;
          });
        }
      };
      microphone = open;
      try {
        const result = await send({ ...envelope, type: "microphone-open", id: nextId(), payload: { sampleRate: context.sampleRate } }, GUEST_MICROPHONE_OPEN_TIMEOUT_MS);
        if (!result || !("opened" in result) || result.opened !== true) {
          throw new HostRequestError("HOST_REJECTED", "Host did not open the microphone.");
        }
        await resumed;
        if (microphone !== open)
          throw new HostRequestError("DISCONNECTED", "The microphone closed while it was opening.");
      } catch (error) {
        if (microphone === open)
          microphone = null;
        open.release();
        postClose();
        throw error;
      }
      return {
        stream: destination.stream,
        close: () => {
          if (microphone !== open)
            return;
          microphone = null;
          open.release();
          postClose();
        },
        onEnded: (listener) => {
          endedListeners.add(listener);
          return () => {
            endedListeners.delete(listener);
          };
        }
      };
    };
    const handleMessage = (message) => {
      if (message.type === "microphone-audio") {
        microphone?.queue.push(message.payload.samples);
        return;
      }
      const open = microphone;
      if (!open)
        return;
      microphone = null;
      open.release();
      for (const listener of open.endedListeners) {
        try {
          listener(message.payload.reason);
        } catch (error) {
          console.error(error);
        }
      }
    };
    const release = () => {
      if (!microphone)
        return;
      postClose();
      microphone.release();
      microphone = null;
    };
    return { open, handleMessage, release };
  };
  // node_modules/@openchamber/sdk/dist/status-controls.js
  var GUEST_STATUS_CONTROLS_MAX = 4;
  var GUEST_STATUS_CONTROL_ID = /^[a-z][a-z0-9-]{0,39}$/;
  var GUEST_STATUS_CONTROL_LABEL_MAX = 60;
  var GUEST_STATUS_CONTROL_OPTIONS_MAX = 16;
  var GUEST_STATUS_CONTROL_VALUE_MAX = 80;
  var isControlObject = (value) => Object(value) === value && !Array.isArray(value);
  var hasOnlyKeys = (value, keys) => Object.keys(value).every((key) => keys.includes(key));
  var isLabel = (value) => String(value) === value && value.length >= 1 && value.length <= GUEST_STATUS_CONTROL_LABEL_MAX;
  var isValue = (value) => String(value) === value && value.length >= 1 && value.length <= GUEST_STATUS_CONTROL_VALUE_MAX;
  var isGuestStatusControls = (controls) => {
    if (!Array.isArray(controls) || controls.length > GUEST_STATUS_CONTROLS_MAX)
      return false;
    const ids = new Set;
    for (const control of controls) {
      if (!isControlObject(control) || !GUEST_STATUS_CONTROL_ID.test(control.id) || !isLabel(control.label))
        return false;
      if (control.disabled !== undefined && control.disabled !== true && control.disabled !== false)
        return false;
      if (ids.has(control.id))
        return false;
      ids.add(control.id);
      if (control.kind === "button") {
        if (!hasOnlyKeys(control, ["kind", "id", "label", "disabled"]))
          return false;
        continue;
      }
      if (control.kind !== "select" || !hasOnlyKeys(control, ["kind", "id", "label", "value", "options", "disabled"]))
        return false;
      if (!isValue(control.value) || !Array.isArray(control.options) || control.options.length < 1 || control.options.length > GUEST_STATUS_CONTROL_OPTIONS_MAX)
        return false;
      const values = new Set;
      for (const option of control.options) {
        if (!isControlObject(option) || !hasOnlyKeys(option, ["value", "label"]) || !isValue(option.value) || !isLabel(option.label) || values.has(option.value))
          return false;
        values.add(option.value);
      }
      if (!values.has(control.value))
        return false;
    }
    return true;
  };
  // node_modules/@openchamber/sdk/dist/status-summary.js
  var GUEST_STATUS_SUMMARY_MAX = 60;
  var normalizeGuestStatusSummary = (summary) => {
    if (summary === null || summary === undefined) {
      return { ok: true, summary: null };
    }
    if (typeof summary !== "string") {
      return {
        ok: false,
        message: `Status summary must be a string of 1 to ${GUEST_STATUS_SUMMARY_MAX} characters, or null.`
      };
    }
    const trimmed = summary.trim();
    if (trimmed.length === 0) {
      return { ok: true, summary: null };
    }
    if (trimmed.length > GUEST_STATUS_SUMMARY_MAX) {
      return {
        ok: false,
        message: `Status summary must be at most ${GUEST_STATUS_SUMMARY_MAX} characters.`
      };
    }
    return { ok: true, summary: trimmed };
  };
  var guestStatusSummaryCalls = (request, nextId, refuse, currentScope) => ({
    setStatusSummary: (summary) => {
      const scope = currentScope();
      if (scope === undefined) {
        return refuse("UNSUPPORTED", "This host does not support status summaries.");
      }
      const normalized = normalizeGuestStatusSummary(summary);
      if (!normalized.ok) {
        return refuse("HOST_REJECTED", normalized.message);
      }
      return request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "status-summary",
        id: nextId(),
        payload: { summary: normalized.summary, scope }
      });
    }
  });
  // node_modules/@openchamber/sdk/dist/manifest.js
  var GUEST_PROVIDER_LOGO_BYTES_MAX = 1024 * 1024;
  var TRACKER_URL_TOKENS = ["{id}", "{segment}", "{segments+}"];
  var TRACKER_URL_TOKEN_SET = new Set(TRACKER_URL_TOKENS);
  // node_modules/@openchamber/sdk/dist/session-events.js
  var GUEST_SESSION_EVENT_TYPES = [
    "turn-finished",
    "turn-failed",
    "permission-asked",
    "question-asked",
    "turn-started",
    "session-created",
    "session-archived",
    "session-deleted"
  ];
  var SESSION_EVENTS_IDLE_MS = 10 * 60000;
  var EVENT_TYPES = new Set(GUEST_SESSION_EVENT_TYPES);
  // node_modules/@openchamber/sdk/dist/service-host.js
  var SERVICE_SCHEDULE_IDLE_MS = 10 * 60000;
  var MENTIONS_IDLE_MS = 10 * 60000;
  // node_modules/@openchamber/sdk/dist/file-editor.js
  var GUEST_FILE_EDITOR_CONTENT_MAX = 20000000;
  var GUEST_FILE_EDITOR_VERSION_MAX = 256;
  var patternExpressions = new Map;
  var fileEditorPayloadSize = (value) => ("bytes" in value) ? value.bytes.byteLength : value.content.length;
  var sameFileEditorDocument = (left, right) => {
    if (left.path !== right.path || left.readOnly !== right.readOnly)
      return false;
    if (left.encoding === "text" || right.encoding === "text") {
      return left.encoding === "text" && right.encoding === "text" && left.content === right.content;
    }
    if (left.bytes.byteLength !== right.bytes.byteLength)
      return false;
    for (let index = 0;index < left.bytes.byteLength; index += 1) {
      if (left.bytes[index] !== right.bytes[index])
        return false;
    }
    return true;
  };
  // node_modules/@openchamber/sdk/dist/model-picker.js
  var GUEST_MODEL_PROVIDER_ID_MAX = 128;
  var GUEST_MODEL_ID_MAX = 256;
  var GUEST_MODEL_PICK_TIMEOUT_MS = 86400000;
  var isBoundedText = (value, max) => String(value) === value && value.length > 0 && value.length <= max;
  var isGuestModelRef = (value) => value !== null && value !== undefined && Object(value) === value && isBoundedText(value.providerID, GUEST_MODEL_PROVIDER_ID_MAX) && isBoundedText(value.modelID, GUEST_MODEL_ID_MAX);
  var isPickModelResult = (value) => Boolean(value && "model" in value && (value.model === null || isGuestModelRef(value.model)));
  var guestModelPickerCalls = (send, nextId, refuse, hostHasPicker) => ({
    pickModel: async (request = {}) => {
      if (!hostHasPicker())
        return refuse("UNSUPPORTED", "This OpenChamber cannot show its model picker to extensions.");
      const current = request.current;
      if (current !== undefined && !isGuestModelRef(current))
        return refuse("HOST_REJECTED", "current needs a providerID and a modelID.");
      const result = await send({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "pick-model",
        id: nextId(),
        payload: current ? { current: { providerID: current.providerID, modelID: current.modelID } } : {}
      }, GUEST_MODEL_PICK_TIMEOUT_MS);
      if (!isPickModelResult(result))
        return refuse("HOST_REJECTED", "Host did not return a model choice.");
      return result.model;
    }
  });

  // node_modules/@openchamber/sdk/dist/notify.js
  var GUEST_NOTIFY_TITLE_MAX = 120;
  var GUEST_NOTIFY_BODY_MAX = 500;
  var GUEST_NOTIFY_TAG_MAX = 128;
  var isGuestNotifyResult = (value) => Boolean(value && "delivered" in value && (value.delivered === true || value.delivered === false && ("reason" in value) && value.reason === "extension-disabled"));
  var guestNotifyCalls = (send, nextId, refuse, hostSupportsNotify) => ({
    notify: async (payload) => {
      if (!hostSupportsNotify()) {
        return refuse("UNSUPPORTED", "This host does not support extension notifications.");
      }
      const title = payload.title.trim();
      if (!title || title.length > GUEST_NOTIFY_TITLE_MAX) {
        return refuse("HOST_REJECTED", `Notification title must contain 1 to ${GUEST_NOTIFY_TITLE_MAX} characters.`);
      }
      const next = { title };
      if (payload.body !== undefined) {
        const body = payload.body.trim();
        if (!body || body.length > GUEST_NOTIFY_BODY_MAX) {
          return refuse("HOST_REJECTED", `Notification body must contain 1 to ${GUEST_NOTIFY_BODY_MAX} characters.`);
        }
        next.body = body;
      }
      if (payload.tag !== undefined) {
        const tag = payload.tag.trim();
        if (!tag || tag.length > GUEST_NOTIFY_TAG_MAX) {
          return refuse("HOST_REJECTED", `Notification tag must contain 1 to ${GUEST_NOTIFY_TAG_MAX} characters.`);
        }
        next.tag = tag;
      }
      if (payload.showWhenFocused !== undefined) {
        next.showWhenFocused = payload.showWhenFocused;
      }
      const result = await send({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "notify",
        id: nextId(),
        payload: next
      });
      if (!isGuestNotifyResult(result)) {
        return refuse("HOST_REJECTED", "Host did not return a notification result.");
      }
      return result;
    }
  });

  // node_modules/@openchamber/sdk/dist/opencode-plugin.js
  var GUEST_OPENCODE_PLUGIN_OPTIONS_MAX = 32;
  var GUEST_OPENCODE_PLUGIN_OPTION_ID = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
  var GUEST_OPENCODE_PLUGIN_OPTIONS_BYTES_MAX = 65536;
  var RESERVED_OPTION_KEYS = new Set(["prototype", "constructor"]);
  var isStringPrimitive = (value) => value !== null && value !== undefined && Object(value) !== value && String(value) === value;
  var isBooleanPrimitive = (value) => value === true || value === false;
  var isOptionValue = (value) => isStringPrimitive(value) || Number.isFinite(value) || isBooleanPrimitive(value);
  var isSafePluginOptionKey = (key) => isStringPrimitive(key) && GUEST_OPENCODE_PLUGIN_OPTION_ID.test(key) && !RESERVED_OPTION_KEYS.has(key);
  var isPlainObject = (value) => {
    if (value === null || value === undefined || Array.isArray(value) || Object(value) !== value)
      return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === null || prototype === Object.prototype;
  };
  var isOpenCodePluginOptionsObject = (value) => {
    if (!isPlainObject(value))
      return false;
    const entries = Object.entries(Object.getOwnPropertyDescriptors(value)).filter(([, descriptor]) => descriptor.enumerable);
    if (entries.length > GUEST_OPENCODE_PLUGIN_OPTIONS_MAX)
      return false;
    if (!entries.every(([key, descriptor]) => ("value" in descriptor) && isSafePluginOptionKey(key) && isOptionValue(descriptor.value))) {
      return false;
    }
    return new TextEncoder().encode(JSON.stringify(value)).byteLength <= GUEST_OPENCODE_PLUGIN_OPTIONS_BYTES_MAX;
  };
  var isOpenCodePluginOptionsUpdate = (value) => {
    if (!isPlainObject(value))
      return false;
    const descriptors = Object.entries(Object.getOwnPropertyDescriptors(value)).filter(([, descriptor]) => descriptor.enumerable);
    for (const [key, descriptor] of descriptors) {
      if (!("value" in descriptor))
        return false;
      if (key === "options") {
        if (descriptor.value !== undefined && !isOpenCodePluginOptionsObject(descriptor.value))
          return false;
      } else if (key === "unset") {
        if (descriptor.value !== undefined) {
          if (!Array.isArray(descriptor.value) || descriptor.value.length > GUEST_OPENCODE_PLUGIN_OPTIONS_MAX)
            return false;
          if (!descriptor.value.every((entry) => isStringPrimitive(entry) && isSafePluginOptionKey(entry)))
            return false;
        }
      } else if (key === "replace") {
        if (descriptor.value !== undefined && !isBooleanPrimitive(descriptor.value))
          return false;
      } else {
        return false;
      }
    }
    return true;
  };
  var isSecretsSet = (value) => Array.isArray(value) && value.length <= GUEST_OPENCODE_PLUGIN_OPTIONS_MAX && value.every((entry) => isStringPrimitive(entry) && isSafePluginOptionKey(entry));
  var isOpenCodePluginOptionsResult = (value) => Boolean(value && "kind" in value && value.kind === "opencode-plugin-options" && isOpenCodePluginOptionsObject(value.options) && isSecretsSet(value.secretsSet) && (value.applied === undefined || isBooleanPrimitive(value.applied)));

  // node_modules/@openchamber/sdk/dist/opencode-plugin-client.js
  var envelope = { channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION };
  var toSnapshot = (result) => result.applied === undefined ? { options: result.options, secretsSet: result.secretsSet } : { options: result.options, secretsSet: result.secretsSet, applied: result.applied };
  var isPlainUpdateRecord = (value) => {
    if (Array.isArray(value))
      return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === null || prototype === Object.prototype;
  };
  var isStringPrimitive2 = (value) => Object(value) !== value && String(value) === value;
  var guestOpenCodePluginOptionsCalls = ({ send, nextId, refuse, hostSupportsOptions, emit }) => {
    const listeners = new Set;
    let lastSnapshot = null;
    const calls = {
      getOpenCodePluginOptions: async () => {
        if (!hostSupportsOptions()) {
          return refuse("UNSUPPORTED", "This OpenChamber does not support OpenCode plugin options.");
        }
        const result = await send({
          ...envelope,
          type: "opencode-plugin-options-get",
          id: nextId()
        });
        if (!isOpenCodePluginOptionsResult(result)) {
          return refuse("HOST_REJECTED", "Host did not return OpenCode plugin options.");
        }
        return toSnapshot(result);
      },
      setOpenCodePluginOptions: async (options, update) => {
        if (!hostSupportsOptions()) {
          return refuse("UNSUPPORTED", "This OpenChamber does not support OpenCode plugin options.");
        }
        if (!isOpenCodePluginOptionsObject(options)) {
          return refuse("HOST_REJECTED", "Plugin options must be a bounded JSON object with safe keys.");
        }
        const payload = { options };
        if (update !== undefined) {
          if (update === null || Object(update) !== update || !isPlainUpdateRecord(update)) {
            return refuse("HOST_REJECTED", "Plugin options update settings must be a plain object.");
          }
          const updateEntries = Object.entries(Object.getOwnPropertyDescriptors(update)).filter(([, descriptor]) => descriptor.enumerable);
          for (const [key, descriptor] of updateEntries) {
            if (!("value" in descriptor) || key !== "unset" && key !== "replace") {
              return refuse("HOST_REJECTED", "Plugin options update only supports unset and replace.");
            }
          }
          if (update.unset !== undefined)
            payload.unset = update.unset;
          if (update.replace !== undefined)
            payload.replace = update.replace;
        }
        if (!isOpenCodePluginOptionsUpdate(payload)) {
          return refuse("HOST_REJECTED", "Plugin options update is invalid.");
        }
        const result = await send({
          ...envelope,
          type: "opencode-plugin-options-set",
          id: nextId(),
          payload
        });
        if (!isOpenCodePluginOptionsResult(result)) {
          return refuse("HOST_REJECTED", "Host did not return updated OpenCode plugin options.");
        }
        return toSnapshot(result);
      },
      onOpenCodePluginOptions: (listener) => {
        listeners.add(listener);
        if (lastSnapshot)
          listener(lastSnapshot);
        return () => {
          listeners.delete(listener);
        };
      }
    };
    return {
      calls,
      push: ({ payload }) => {
        if (!isOpenCodePluginOptionsObject(payload.options) || !Array.isArray(payload.secretsSet) || !payload.secretsSet.every((entry) => isStringPrimitive2(entry) && isSafePluginOptionKey(entry))) {
          return;
        }
        const snapshot = payload.applied === undefined ? { options: payload.options, secretsSet: payload.secretsSet } : { options: payload.options, secretsSet: payload.secretsSet, applied: payload.applied };
        lastSnapshot = snapshot;
        emit(listeners, snapshot);
      },
      dispose: () => {
        listeners.clear();
        lastSnapshot = null;
      }
    };
  };

  // node_modules/@openchamber/sdk/dist/host-ready.js
  var guestReadyCalls = (listeners, lastReady) => {
    const onReady = (listener) => {
      listeners.add(listener);
      const ready = lastReady();
      if (ready)
        listener(ready);
      return () => {
        listeners.delete(listener);
      };
    };
    const onLocale = (listener) => {
      let delivered = null;
      return onReady((context) => {
        if (context.locale === delivered)
          return;
        delivered = context.locale;
        listener(context.locale);
      });
    };
    return { onReady, onLocale };
  };

  // node_modules/@openchamber/sdk/dist/popover.js
  var GUEST_POPOVER_ID = /^[A-Za-z0-9_-]{1,80}$/;
  var GUEST_POPOVER_COORDINATE_MAX = 1e5;
  var GUEST_POPOVER_WIDTH_MIN = 160;
  var GUEST_POPOVER_WIDTH_MAX = 640;
  var GUEST_POPOVER_HEIGHT_MIN = 48;
  var GUEST_POPOVER_HEIGHT_MAX = 480;
  var GUEST_POPOVER_DATA_MAX = 16000;
  var GUEST_POPOVER_DATA_DEPTH_MAX = 32;
  var GUEST_POPOVER_SIDES = ["left", "right", "top", "bottom"];
  var hasBoundedJsonTree = (value, depth = 0, budget = { remaining: GUEST_POPOVER_DATA_MAX }) => {
    if (--budget.remaining < 0 || depth >= GUEST_POPOVER_DATA_DEPTH_MAX)
      return false;
    if (value === null)
      return true;
    const children = Array.isArray(value) ? value : Object(value) === value ? Object.values(value) : [];
    for (const item of children) {
      if (!hasBoundedJsonTree(item, depth + 1, budget))
        return false;
    }
    return true;
  };
  var isFiniteJson = (value) => {
    if (value === null || value === true || value === false)
      return true;
    if (Array.isArray(value))
      return Object.keys(value).every((key) => /^(0|[1-9]\d*)$/.test(key) && Number(key) < value.length) && value.every(isFiniteJson);
    if (Object(value) === value) {
      const prototype = Object.getPrototypeOf(value);
      return (prototype === null || prototype === Object.prototype) && Object.values(value).every(isFiniteJson);
    }
    return String(value) === value || Number.isFinite(value);
  };
  var isGuestPopoverRequest = (request) => {
    try {
      if (String(request.id) !== request.id || !GUEST_POPOVER_ID.test(request.id) || !Number.isFinite(request.anchor.x) || Math.abs(request.anchor.x) > GUEST_POPOVER_COORDINATE_MAX || !Number.isFinite(request.anchor.y) || Math.abs(request.anchor.y) > GUEST_POPOVER_COORDINATE_MAX || !Number.isFinite(request.anchor.width) || !Number.isFinite(request.anchor.height) || request.anchor.width <= 0 || request.anchor.height <= 0 || request.anchor.width > GUEST_POPOVER_COORDINATE_MAX || request.anchor.height > GUEST_POPOVER_COORDINATE_MAX || !Number.isInteger(request.width) || request.width < GUEST_POPOVER_WIDTH_MIN || request.width > GUEST_POPOVER_WIDTH_MAX || !Number.isInteger(request.height) || request.height < GUEST_POPOVER_HEIGHT_MIN || request.height > GUEST_POPOVER_HEIGHT_MAX || request.side !== undefined && !GUEST_POPOVER_SIDES.includes(request.side) || request.focus !== undefined && request.focus !== true && request.focus !== false || !hasBoundedJsonTree(request.data) || !isFiniteJson(request.data))
        return false;
      return JSON.stringify(request.data).length <= GUEST_POPOVER_DATA_MAX;
    } catch {
      return false;
    }
  };
  var guestPopoverBlockName = (ready) => ready?.surface === "block" && ready.block?.placement === "popover" ? ready.block.name : null;
  var guestPopoverEscapeHandler = (ready, close) => (event) => {
    if (!("key" in event) || event.key !== "Escape")
      return;
    const frame = ready();
    const id = frame?.surface === "popover" ? frame.popover?.id : guestPopoverBlockName(frame);
    if (!id)
      return;
    event.preventDefault();
    close(id);
  };

  // node_modules/@openchamber/sdk/dist/navigation.js
  var GUEST_COMMIT_SHA = /^[0-9a-f]{7,64}$/i;
  var isGuestCommitSha = (value) => GUEST_COMMIT_SHA.test(value);
  var GUEST_WALKTHROUGH_BASE_MAX = 255;
  var guestNavigationCalls = (request, nextId, refuse) => ({
    openSurface: (surfaceId, options) => request({
      channel: OPENCHAMBER_SDK_CHANNEL,
      v: OPENCHAMBER_SDK_API_VERSION,
      type: "open-surface",
      id: nextId(),
      payload: options === undefined ? { surfaceId } : { surfaceId, options }
    }),
    openCommit: (sha) => isGuestCommitSha(sha) ? request({ channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION, type: "open-commit", id: nextId(), payload: { sha } }) : refuse("Commit id must be 7 to 64 hex characters."),
    openWalkthrough: ({ base }) => {
      const trimmed = base.trim();
      if (!trimmed || trimmed.length > GUEST_WALKTHROUGH_BASE_MAX)
        return refuse(`Base must contain 1 to ${GUEST_WALKTHROUGH_BASE_MAX} characters.`);
      return request({ channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION, type: "open-walkthrough", id: nextId(), payload: { base: trimmed } });
    }
  });

  // node_modules/@openchamber/sdk/dist/page-dirty.js
  var GUEST_PAGE_DIRTY_REASON_MAX = 200;
  var isUnsafeReasonCode = (code) => code <= 31 || code >= 127 && code <= 159 || code === 1564 || code === 8206 || code === 8207 || code >= 8234 && code <= 8238 || code >= 8294 && code <= 8297;
  var normalizePageDirtyReason = (value) => {
    if (value === undefined || String(value) !== value)
      return;
    let scrubbed = "";
    for (let index = 0;index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      scrubbed += isUnsafeReasonCode(code) ? " " : value[index];
    }
    const cleaned = scrubbed.replace(/\s+/g, " ").trim().slice(0, GUEST_PAGE_DIRTY_REASON_MAX).trim();
    return cleaned.length > 0 ? cleaned : undefined;
  };
  var normalizePageDirtyState = (state) => {
    if (!state.dirty)
      return { dirty: false };
    const reason = normalizePageDirtyReason(state.reason);
    return reason ? { dirty: true, reason } : { dirty: true };
  };
  var createPageDirtyClient = (options) => {
    let pending = null;
    let lastSent = null;
    const transmit = (normalized) => {
      if (!options.canPost() || !options.isSupported())
        return;
      if (lastSent && lastSent.dirty === normalized.dirty && lastSent.reason === normalized.reason)
        return;
      lastSent = { dirty: normalized.dirty, reason: normalized.reason };
      options.post({ ...options.envelope, type: "page-dirty", payload: normalized });
    };
    return {
      report: (state) => {
        if (!options.canPost() || !state || state.dirty !== true && state.dirty !== false)
          return;
        const normalized = normalizePageDirtyState(state);
        if (!options.hasReady()) {
          pending = normalized;
          return;
        }
        transmit(normalized);
      },
      onReady: (supported) => {
        if (!supported) {
          pending = null;
          lastSent = null;
          return;
        }
        if (pending !== null) {
          const queued = pending;
          pending = null;
          transmit(queued);
        }
      },
      dispose: () => {
        pending = null;
        lastSent = null;
      }
    };
  };
  // node_modules/@openchamber/sdk/dist/contract.js
  var GUEST_BLOCK_ANSWER_MAX = 2000;
  var GUEST_FILE_STAT_KINDS = ["file", "directory", "other", "missing"];
  var isStartSessionResult = (value) => Boolean(value && "sessionId" in value);
  var isPromptResult = (value) => Boolean(value && "sent" in value && !("sessionId" in value));
  var GUEST_TOAST_MAX = 500;
  var GUEST_CLIPBOARD_TEXT_MAX = 32000;
  var GUEST_COMPOSE_TEXT_MAX = 16000;
  var GUEST_ATTACH_ID_MAX = 128;
  var GUEST_ATTACH_TITLE_MAX = 200;
  var GUEST_ATTACH_URL_MAX = 2000;
  var GUEST_ATTACH_TEXT_MAX = 16000;
  var GUEST_ATTACH_AUTHOR_MAX = 80;
  var GUEST_ATTACH_BRANCH_MAX = 200;
  var GUEST_ATTACH_DATA_MAX = 16000;
  var GUEST_REQUEST_PATH_MAX = 2000;
  var GUEST_REQUEST_TIMEOUT_MS = 20000;
  var GUEST_FILE_PATH_MAX = 1024;
  var GUEST_FILE_CONTENT_MAX = 2000000;
  var GUEST_GENERATE_PROMPT_MAX = 64000;
  var GUEST_GENERATE_SYSTEM_MAX = 8000;
  var GUEST_GENERATE_OUTPUT_TOKENS_MAX = 4000;
  var GUEST_GENERATE_TIMEOUT_MS = 960000;
  var GUEST_GENERATE_LATE_KEEP_MS = 60 * 60000;
  var GUEST_BADGE_MAX = 999;
  var GUEST_FRAME_HEIGHT_MAX = 1e4;
  var GUEST_RESOLVE_ERROR_MAX = 500;
  var GUEST_TRACKER_ID_MAX = 1024;
  var GUEST_TRACKER_QUERY_MAX = 512;
  var GUEST_TRACKER_CURSOR_MAX = 2048;
  var GUEST_TRACKER_STATE_MAX = 32;
  var GUEST_TRACKER_TIMEOUT_MS = 120000;
  var HOST_REQUEST_ERROR_CODES = [
    "HOST_UNAVAILABLE",
    "HOST_TIMEOUT",
    "HOST_REJECTED",
    "DISCONNECTED",
    "DISABLED",
    "BAD_PATH",
    "NO_INTEGRATION",
    "NO_SERVICE",
    "SERVICE_FAILED",
    "REQUEST_FAILED",
    "RESPONSE_TOO_LARGE",
    "NO_SESSION",
    "SESSION_BUSY",
    "NOT_GRANTED",
    "NO_DIRECTORY",
    "NOT_FOUND",
    "FILE_TOO_LARGE",
    "DENIED",
    "NO_MODEL",
    "MODEL_FAILED",
    "TOO_MANY_NOTIFICATIONS",
    "UNSUPPORTED"
  ];
  var SERVICE_STATUS_VALUES = ["stopped", "starting", "ready", "failed"];
  var hostRequestErrorCodeSet = new Set(HOST_REQUEST_ERROR_CODES);
  var isHostRequestErrorCode = (value) => hostRequestErrorCodeSet.has(value);
  var resolveHostRequestErrorCode = (value) => value && isHostRequestErrorCode(value) ? value : "HOST_REJECTED";
  var isJsonValue = (value) => {
    if (value === undefined)
      return false;
    if (value === null || value === true || value === false)
      return true;
    if (String(value) === value)
      return true;
    if (Number(value) === value)
      return Number.isFinite(value);
    if (Array.isArray(value))
      return value.every(isJsonValue);
    if (Object(value) === value)
      return Object.values(value).every(isJsonValue);
    return false;
  };
  var isAttachData = (value) => isJsonValue(value) && JSON.stringify(value).length <= GUEST_ATTACH_DATA_MAX;
  var clampBranch = (value) => value?.trim().slice(0, GUEST_ATTACH_BRANCH_MAX) ?? "";
  var clampAttachRequest = (request) => {
    const id = request.id.trim().slice(0, GUEST_ATTACH_ID_MAX);
    const title = request.title.trim().slice(0, GUEST_ATTACH_TITLE_MAX);
    const url = request.url.trim().slice(0, GUEST_ATTACH_URL_MAX);
    const text = request.text?.trim().slice(0, GUEST_ATTACH_TEXT_MAX);
    const author = request.author?.trim().slice(0, GUEST_ATTACH_AUTHOR_MAX);
    const kind = request.kind === "pull" ? "pull" : "issue";
    const next = {
      providerId: request.providerId.trim(),
      id,
      title: title || id,
      url,
      kind
    };
    if (text) {
      next.text = text;
    }
    if (author) {
      next.author = author;
    }
    if (kind === "pull") {
      const head = clampBranch(request.branches?.head);
      const base = clampBranch(request.branches?.base);
      if (head && base) {
        next.branches = { head, base };
      }
    }
    if (isAttachData(request.data)) {
      next.data = request.data;
    }
    return next;
  };
  var clampStartSessionRequest = (request) => {
    const next = clampAttachRequest(request);
    if (request.projectId)
      next.projectId = request.projectId;
    if (request.navigation)
      next.navigation = request.navigation;
    if (request.worktree) {
      next.worktree = request.worktree;
    }
    return next;
  };
  var clampPromptRequest = (request) => {
    const next = {
      text: request.text.trim().slice(0, GUEST_COMPOSE_TEXT_MAX)
    };
    if (request.send) {
      next.send = true;
    }
    return next;
  };
  var clampBadgeCount = (count) => {
    if (count === null || !Number.isFinite(count))
      return null;
    return Math.min(GUEST_BADGE_MAX, Math.max(0, Math.round(count)));
  };
  var clampFrameHeight = (height) => {
    if (!Number.isFinite(height))
      return 0;
    return Math.min(GUEST_FRAME_HEIGHT_MAX, Math.max(0, Math.ceil(height)));
  };
  var isGuestFilePath = (value) => value.length > 0 && value.length <= GUEST_FILE_PATH_MAX && !value.includes("\x00") && !value.includes("\\");
  var isGuestRequestPath = (value) => {
    if (!value.startsWith("/") || value.includes("\x00") || value.includes("\\") || value.includes("://")) {
      return false;
    }
    if (value.length > GUEST_REQUEST_PATH_MAX) {
      return false;
    }
    const segments = value.split("/");
    return !segments.some((segment) => segment === "." || segment === "..");
  };
  var serviceStatusSet = new Set(SERVICE_STATUS_VALUES);
  var isServiceStatusResult = (value) => Boolean(value && "status" in value && serviceStatusSet.has(String(value.status)) && !("body" in value));
  var isFileReadResult = (value) => Boolean(value && "content" in value && String(value.content) === value.content);
  var isFileWriteResult = (value) => Boolean(value && "written" in value && value.written === true);
  var isFileListResult = (value) => Boolean(value && "entries" in value && Array.isArray(value.entries));
  var fileStatKindSet = new Set(GUEST_FILE_STAT_KINDS);
  var isFileStatResult = (value) => Boolean(value && "kind" in value && "size" in value && fileStatKindSet.has(String(value.kind)) && Number.isFinite(value.size));
  var isGenerateResult = (value) => Boolean(value && "text" in value && String(value.text) === value.text && !("status" in value));
  var HOST_PUSH_TYPES = new Set([
    "workspace",
    "shells",
    "knowledge",
    "workflow-runs",
    "ready",
    "directory",
    "session",
    "connection",
    "settings",
    "opencode-plugin-options",
    "session-lifecycle",
    "item",
    "resolve",
    "action",
    "service-event",
    "status-control-event",
    "popover-closed",
    "file-open",
    "file-snapshot",
    "file-saved",
    "generate-late",
    "microphone-audio",
    "microphone-ended"
  ]);
  var asWireRecord = (data) => Object(data) === data ? data : null;
  var isNonEmptyString = (value) => String(value) === value && value.length > 0;
  var readResultMessage = (wire) => {
    if (!isNonEmptyString(wire.id))
      return null;
    if (wire.ok === true) {
      const message = {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "result",
        id: wire.id,
        ok: true
      };
      if (Object(wire.payload) === wire.payload) {
        message.payload = wire.payload;
      }
      return message;
    }
    if (wire.ok === false && isNonEmptyString(wire.error)) {
      return {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "result",
        id: wire.id,
        ok: false,
        error: wire.error,
        code: resolveHostRequestErrorCode(isNonEmptyString(wire.code) ? wire.code : undefined)
      };
    }
    return null;
  };
  var readHostMessage = (data) => {
    const wire = asWireRecord(data);
    if (!wire || wire.channel !== OPENCHAMBER_SDK_CHANNEL || wire.v !== OPENCHAMBER_SDK_API_VERSION)
      return null;
    if (wire.type === "result")
      return readResultMessage(wire);
    if (!HOST_PUSH_TYPES.has(String(wire.type)) || Object(wire.payload) !== wire.payload)
      return null;
    return wire;
  };

  // node_modules/@openchamber/sdk/dist/session-links.js
  var guestSessionLinkCalls = (request, nextId, refuse, hostSupportsTargets) => {
    const envelope = { channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION };
    const badTarget = (sessionId) => sessionId !== undefined && (!sessionId.trim() || sessionId.length > 1024);
    const unsupported = () => refuse("UNSUPPORTED", "This OpenChamber cannot target a session or remove a link.");
    return {
      sessionLink: (payload) => {
        if (badTarget(payload.sessionId))
          return refuse("HOST_REJECTED", "Identity must contain 1 to 1024 characters.");
        if (payload.sessionId !== undefined && !hostSupportsTargets())
          return unsupported();
        return request({ ...envelope, type: "session-link", id: nextId(), payload: { ...clampAttachRequest(payload), sessionId: payload.sessionId } });
      },
      sessionUnlink: ({ url, sessionId }) => {
        if (badTarget(sessionId))
          return refuse("HOST_REJECTED", "Identity must contain 1 to 1024 characters.");
        if (!hostSupportsTargets())
          return unsupported();
        const address = url.trim().slice(0, GUEST_ATTACH_URL_MAX);
        if (!address)
          return refuse("BAD_PATH", "A link URL is required.");
        return request({ ...envelope, type: "session-unlink", id: nextId(), payload: { url: address, sessionId } });
      }
    };
  };

  // node_modules/@openchamber/sdk/dist/service-bytes.js
  var GUEST_SERVICE_BYTES_MAX = 67108864;
  var GUEST_SERVICE_BYTES_TIMEOUT_MS = 300000;
  var isGuestRequestResult = (value) => Boolean(value && "status" in value && "body" in value && Number.isInteger(value.status));
  var isGuestServiceBytesResult = (value) => Boolean(value && "status" in value && "bytes" in value && Number.isInteger(value.status) && value.bytes instanceof Uint8Array);
  var guestServiceRequestCall = (send, nextId, refuse, rejectBadPath, hostMovesBytes) => {
    async function serviceRequest(payload) {
      if (!isGuestRequestPath(payload.path))
        return rejectBadPath();
      const wantsBytes = payload.responseType === "bytes";
      const binary = payload.bytes !== undefined || wantsBytes;
      if (binary && !hostMovesBytes()) {
        return refuse("UNSUPPORTED", "This OpenChamber cannot move bytes between a panel and its service.");
      }
      if (payload.bytes !== undefined) {
        if (!(payload.bytes instanceof Uint8Array) || payload.body !== undefined || payload.method === "GET") {
          return refuse("HOST_REJECTED", "Send bytes as a Uint8Array, without a body, on a method other than GET.");
        }
        if (payload.bytes.byteLength > GUEST_SERVICE_BYTES_MAX) {
          return refuse("FILE_TOO_LARGE", `Bytes are over ${GUEST_SERVICE_BYTES_MAX}.`);
        }
      }
      const message = {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "service-request",
        id: nextId(),
        payload
      };
      const result = await (binary ? send(message, GUEST_SERVICE_BYTES_TIMEOUT_MS) : send(message));
      if (wantsBytes) {
        if (isGuestServiceBytesResult(result))
          return result;
      } else if (isGuestRequestResult(result)) {
        return result;
      }
      return refuse("HOST_REJECTED", "Host service request result was empty.");
    }
    return serviceRequest;
  };

  // node_modules/@openchamber/sdk/dist/project-icon.js
  var isGuestProjectIcon = (value) => {
    if (!value || Object(value) !== value)
      return false;
    const icon = value;
    if (icon.kind === "image") {
      const mime = String(icon.mime);
      const dataUrl = String(icon.dataUrl);
      const background = icon.background === null ? null : String(icon.background);
      return mime === icon.mime && mime.length > 0 && dataUrl === icon.dataUrl && dataUrl.startsWith("data:") && (background === null || background === icon.background);
    }
    if (icon.kind === "symbol") {
      const symbol = String(icon.symbol);
      const color = icon.color === null ? null : String(icon.color);
      return symbol === icon.symbol && symbol.length > 0 && (color === null || color === icon.color);
    }
    return false;
  };

  // node_modules/@openchamber/sdk/dist/workspace-client.js
  var guestWorkspaceCalls = (send, nextId, requireIdentity, refuse) => {
    const envelope = { channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION };
    const readWorkspace = async (query) => {
      if (query.kind !== "projects")
        requireIdentity(query.projectId);
      const result = await send({ ...envelope, type: "workspace-read", id: nextId(), payload: query });
      if (!result || !("kind" in result) || !("state" in result) || result.kind !== query.kind)
        return refuse("Host did not return workspace data.");
      return result;
    };
    return {
      listProjects: async () => {
        const result = await readWorkspace({ kind: "projects" });
        if (result.kind !== "projects")
          return refuse("Expected projects.");
        return result;
      },
      getProjectIcon: async (projectId) => {
        requireIdentity(projectId);
        const result = await send({ ...envelope, type: "project-icon", id: nextId(), payload: { projectId } });
        if (!isGuestProjectIcon(result))
          return refuse("Host did not return a project icon.");
        return result;
      },
      listWorktrees: async (projectId) => {
        const result = await readWorkspace({ kind: "worktrees", projectId });
        if (result.kind !== "worktrees")
          return refuse("Expected worktrees.");
        return result;
      },
      listSessions: async (projectId) => {
        const result = await readWorkspace({ kind: "sessions", projectId });
        if (result.kind !== "sessions")
          return refuse("Expected sessions.");
        return result;
      }
    };
  };

  // node_modules/@openchamber/sdk/dist/knowledge-client.js
  var envelope2 = { channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION };
  var isCount = (value) => Number.isSafeInteger(value) && value >= 0;
  var validSnapshot = (snapshot) => Array.isArray(snapshot.plans) && Array.isArray(snapshot.todos) && isCount(snapshot.plansTotal) && isCount(snapshot.todosTotal) && (snapshot.complete === true || snapshot.complete === false) && ["ready", "loading", "error"].includes(snapshot.state);
  var guestKnowledgeCalls = ({ send, post, nextId, isDisposed, emit }) => {
    const listeners = new Map;
    const calls = {
      listKnowledge: async (projectId, options) => {
        requireIdentity(projectId, GUEST_KNOWLEDGE_ID_MAX);
        const { plansOffset, todosOffset } = options ?? {};
        if ([plansOffset, todosOffset].some((offset) => offset !== undefined && !isCount(offset))) {
          throw new HostRequestError("HOST_REJECTED", "Knowledge offsets must be non-negative safe integers.");
        }
        const result = await send({ ...envelope2, type: "knowledge-list", id: nextId(), payload: { projectId, plansOffset, todosOffset } });
        if (!result || !("kind" in result) || result.kind !== "knowledge" || result.projectId !== projectId || !validSnapshot(result)) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return project knowledge.");
        }
        return result;
      },
      onKnowledge: async (projectId, listener) => {
        requireIdentity(projectId, GUEST_KNOWLEDGE_ID_MAX);
        const subscriptionId = nextId();
        const unsubscribe = () => {
          if (!listeners.delete(subscriptionId) || isDisposed())
            return;
          post({ ...envelope2, type: "knowledge-unsubscribe", id: nextId(), payload: { subscriptionId } });
        };
        listeners.set(subscriptionId, (snapshot) => {
          if (snapshot?.kind === "knowledge" && snapshot.projectId === projectId && validSnapshot(snapshot))
            listener(snapshot);
        });
        try {
          await send({ ...envelope2, type: "knowledge-subscribe", id: nextId(), payload: { subscriptionId, projectId } });
        } catch (error) {
          unsubscribe();
          throw error;
        }
        return unsubscribe;
      },
      readKnowledgePlan: async (projectId, planId) => {
        requireIdentity(projectId, GUEST_KNOWLEDGE_ID_MAX);
        requireIdentity(planId, GUEST_KNOWLEDGE_ID_MAX);
        const result = await send({ ...envelope2, type: "knowledge-read-plan", id: nextId(), payload: { projectId, planId } });
        if (!result || !("id" in result) || result.id !== planId || !("title" in result) || String(result.title) !== result.title || !("body" in result) || String(result.body) !== result.body) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return a project plan.");
        }
        return { id: result.id, title: result.title, body: result.body };
      },
      openKnowledgePlan: async (projectId, planId) => {
        requireIdentity(projectId, GUEST_KNOWLEDGE_ID_MAX);
        requireIdentity(planId, GUEST_KNOWLEDGE_ID_MAX);
        await send({ ...envelope2, type: "knowledge-open-plan", id: nextId(), payload: { projectId, planId } });
      }
    };
    return {
      calls,
      push: ({ payload }) => {
        const listener = listeners.get(payload.subscriptionId);
        if (listener)
          emit([listener], payload.snapshot);
      },
      dispose: () => {
        for (const subscriptionId of listeners.keys()) {
          post({ ...envelope2, type: "knowledge-unsubscribe", id: nextId(), payload: { subscriptionId } });
        }
        listeners.clear();
      }
    };
  };

  // node_modules/@openchamber/sdk/dist/workflows-client.js
  var envelope3 = { channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION };
  var snapshotFor = (value, sessionId) => Boolean(value && "kind" in value && value.kind === "workflow-runs" && value.sessionId === sessionId && Array.isArray(value.runs) && Number.isSafeInteger(value.runsTotal) && value.runsTotal >= 0 && (value.complete === true || value.complete === false) && ["loading", "ready", "error", "unavailable"].includes(value.state));
  var guestWorkflowsCalls = ({ send, post, nextId, isDisposed, emit }) => {
    const listeners = new Map;
    const postUnsubscribe = (subscriptionId) => post({
      ...envelope3,
      type: "workflow-runs-unsubscribe",
      id: nextId(),
      payload: { subscriptionId }
    });
    const calls = {
      listWorkflowRuns: async (sessionId, options) => {
        requireIdentity(sessionId, GUEST_WORKFLOW_ID_MAX);
        const { runsOffset } = options ?? {};
        if (runsOffset !== undefined && (!Number.isSafeInteger(runsOffset) || runsOffset < 0)) {
          throw new HostRequestError("HOST_REJECTED", "Workflow run offset must be a non-negative safe integer.");
        }
        const result = await send({ ...envelope3, type: "workflow-runs-list", id: nextId(), payload: { sessionId, runsOffset } });
        if (!snapshotFor(result, sessionId)) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return workflow runs for that session.");
        }
        return result;
      },
      onWorkflowRuns: async (sessionId, listener) => {
        requireIdentity(sessionId, GUEST_WORKFLOW_ID_MAX);
        const subscriptionId = nextId();
        const unsubscribe = () => {
          if (listeners.delete(subscriptionId) && !isDisposed())
            postUnsubscribe(subscriptionId);
        };
        listeners.set(subscriptionId, { sessionId, listener });
        try {
          await send({ ...envelope3, type: "workflow-runs-subscribe", id: nextId(), payload: { subscriptionId, sessionId } });
        } catch (error) {
          unsubscribe();
          throw error;
        }
        return unsubscribe;
      },
      openWorkflowRun: async (sessionId, runId) => {
        requireIdentity(sessionId, GUEST_WORKFLOW_ID_MAX);
        requireIdentity(runId, GUEST_WORKFLOW_ID_MAX);
        await send({ ...envelope3, type: "workflow-run-open", id: nextId(), payload: { sessionId, runId } });
      }
    };
    return {
      calls,
      push: ({ payload }) => {
        const entry = listeners.get(payload.subscriptionId);
        if (!entry || !snapshotFor(payload.snapshot, entry.sessionId))
          return;
        if (payload.terminal === true)
          listeners.delete(payload.subscriptionId);
        emit([entry.listener], payload.snapshot);
      },
      dispose: () => {
        for (const subscriptionId of listeners.keys())
          postUnsubscribe(subscriptionId);
        listeners.clear();
      }
    };
  };

  // node_modules/@openchamber/sdk/dist/host-read-client.js
  var guestReadCalls = (transport) => {
    const knowledge = guestKnowledgeCalls(transport);
    const workflows = guestWorkflowsCalls(transport);
    return {
      calls: { ...knowledge.calls, ...workflows.calls },
      push: (message) => {
        if (message.type === "knowledge")
          knowledge.push(message);
        else
          workflows.push(message);
      },
      dispose: () => {
        knowledge.dispose();
        workflows.dispose();
      }
    };
  };
  // node_modules/@openchamber/sdk/dist/tracker-provider-items.js
  var TRACKER_PROVIDER_LIST_MAX = 100;
  var TRACKER_PROVIDER_FIELDS_MAX = 20;
  var TRACKER_PROVIDER_FIELD_LABEL_MAX = 128;
  var TRACKER_PROVIDER_FIELD_VALUE_MAX = 1024;

  // node_modules/@openchamber/sdk/dist/tracker-reads.js
  var isPeopleFilter = (value) => value === "any" || value === "me" || value === "created";
  var isPriorityFilter = (value) => value === "all" || value === "none" || value === "urgent" || value === "high" || value === "medium" || value === "low";
  var readTrackerText = (value, maximum, label) => {
    const text = value.trim();
    if (!text || text.length > maximum) {
      throw new HostRequestError("HOST_REJECTED", `${label} must contain 1 to ${maximum} characters.`);
    }
    return text;
  };
  var readOptionalText = (value, maximum, label) => value === undefined ? undefined : readTrackerText(value, maximum, label);
  var clampListOptions = (options) => {
    const clamped = {};
    const query = readOptionalText(options.query, GUEST_TRACKER_QUERY_MAX, "Query");
    if (query !== undefined)
      clamped.query = query;
    const cursor = readOptionalText(options.cursor, GUEST_TRACKER_CURSOR_MAX, "Cursor");
    if (cursor !== undefined)
      clamped.cursor = cursor;
    const state = readOptionalText(options.state, GUEST_TRACKER_STATE_MAX, "State filter");
    if (state !== undefined)
      clamped.state = state;
    if (options.people !== undefined) {
      if (!isPeopleFilter(options.people))
        throw new HostRequestError("HOST_REJECTED", `Unknown people filter: ${String(options.people)}`);
      clamped.people = options.people;
    }
    if (options.priority !== undefined) {
      if (!isPriorityFilter(options.priority))
        throw new HostRequestError("HOST_REJECTED", `Unknown priority filter: ${String(options.priority)}`);
      clamped.priority = options.priority;
    }
    if (options.containerId === null)
      clamped.containerId = null;
    else if (options.containerId !== undefined)
      clamped.containerId = readTrackerText(options.containerId, GUEST_TRACKER_ID_MAX, "Container id");
    return clamped;
  };
  var isTrackerCategory = (value) => value === "triage" || value === "backlog" || value === "todo" || value === "in-progress" || value === "done" || value === "canceled";
  var isTrackerPriority = (value) => value === "none" || value === "urgent" || value === "high" || value === "medium" || value === "low";
  var isTrackerContainerKind = (value) => value === "project" || value === "board" || value === "sprint";
  var isText = (value, maximum) => String(value) === value && value.length >= 1 && value.length <= maximum;
  var isBoundedText2 = (value, maximum) => String(value) === value && value.length <= maximum;
  var isNullableText = (value, maximum) => value === null || value === undefined || isBoundedText2(value, maximum);
  var isUrl = (value) => isText(value, 2048) && /^https?:\/\//i.test(value) && URL.canParse(value);
  var isTrackerPerson = (person) => Object(person) === person && !Array.isArray(person) && isNullableText(person.name, 256) && isNullableText(person.avatarUrl, 2048);
  var isTrackerState = (state) => Object(state) === state && !Array.isArray(state) && (state.id === null || isText(state.id, 1024)) && isBoundedText2(state.name, 256) && (state.category === null || isTrackerCategory(state.category));
  var isTrackerLabel = (label) => Object(label) === label && !Array.isArray(label) && isText(label.id, 1024) && isText(label.name, 256) && isNullableText(label.color, 32);
  var isTrackerField = (field) => Object(field) === field && !Array.isArray(field) && isText(field.id, 1024) && isText(field.label, TRACKER_PROVIDER_FIELD_LABEL_MAX) && isBoundedText2(field.value, TRACKER_PROVIDER_FIELD_VALUE_MAX);
  var isTrackerProgress = (progress) => Object(progress) === progress && !Array.isArray(progress) && Number.isInteger(progress.total) && progress.total >= 0 && Number.isInteger(progress.done) && progress.done >= 0 && (progress.more === true || progress.more === false);
  var isTrackerContainerParent = (parent) => Object(parent) === parent && !Array.isArray(parent) && isText(parent.id, 1024) && isNullableText(parent.key, 64) && isText(parent.name, 256);
  var isTrackerContainer = (container) => Object(container) === container && !Array.isArray(container) && isText(container.id, 1024) && isNullableText(container.key, 64) && isText(container.name, 256) && (container.kind === undefined || isTrackerContainerKind(container.kind)) && (container.parent === undefined || container.parent === null || isTrackerContainerParent(container.parent));
  var isTrackerItemSummary = (item) => Object(item) === item && !Array.isArray(item) && isText(item.provider, 256) && isText(item.id, 1024) && isText(item.identifier, 128) && isBoundedText2(item.title, 4096) && isUrl(item.url) && (item.state === null || isTrackerState(item.state)) && (item.priority === undefined || item.priority === null || isTrackerPriority(item.priority)) && (item.labels === undefined || Array.isArray(item.labels) && item.labels.length <= TRACKER_PROVIDER_LIST_MAX && item.labels.every(isTrackerLabel)) && (item.fields === undefined || Array.isArray(item.fields) && item.fields.length <= TRACKER_PROVIDER_FIELDS_MAX && item.fields.every(isTrackerField)) && (item.assignee === undefined || item.assignee === null || isTrackerPerson(item.assignee)) && (item.container === undefined || item.container === null || isTrackerContainer(item.container)) && (item.progress === undefined || item.progress === null || isTrackerProgress(item.progress)) && isNullableText(item.updatedAt, 64) && (item.parent === undefined || item.parent === null || isTrackerItemSummary(item.parent));
  var isTrackerComment = (comment) => Object(comment) === comment && !Array.isArray(comment) && isText(comment.id, 1024) && isBoundedText2(comment.body, 65536) && isNullableText(comment.createdAt, 64) && (comment.author === null || isTrackerPerson(comment.author));
  var isTrackerItem = (item) => isTrackerItemSummary(item) && isNullableText(item.description, 262144) && (item.comments === undefined || Array.isArray(item.comments) && item.comments.length <= TRACKER_PROVIDER_LIST_MAX && item.comments.every(isTrackerComment)) && (item.children === undefined || Array.isArray(item.children) && item.children.length <= TRACKER_PROVIDER_LIST_MAX && item.children.every(isTrackerItemSummary)) && (item.childrenMore === undefined || item.childrenMore === true || item.childrenMore === false);
  var isTrackerListResult = (result) => {
    if (Object(result) !== result || Array.isArray(result))
      return false;
    if (result.connected === false)
      return true;
    return result.connected === true && Array.isArray(result.items) && result.items.length <= TRACKER_PROVIDER_LIST_MAX && result.items.every(isTrackerItemSummary) && isNullableText(result.cursor, GUEST_TRACKER_CURSOR_MAX) && (result.hasMore === true || result.hasMore === false);
  };
  var isTrackerItemResult = (result) => {
    if (Object(result) !== result || Array.isArray(result))
      return false;
    if (result.connected === false)
      return true;
    return result.connected === true && (result.item === null || isTrackerItem(result.item));
  };
  var isTrackerFilterOptions = (result) => Object(result) === result && !Array.isArray(result) && isText(result.name, 256) && Array.isArray(result.stateFilters) && result.stateFilters.length <= GUEST_TRACKER_STATE_MAX && result.stateFilters.every((state) => isText(state, GUEST_TRACKER_STATE_MAX)) && (result.people === true || result.people === false) && (result.priority === true || result.priority === false);
  var isGuestTrackerResult = (value, op) => {
    if (!value || !("op" in value) || !("result" in value) || op !== undefined && value.op !== op)
      return false;
    if (value.op === "list")
      return isTrackerListResult(value.result);
    if (value.op === "get")
      return isTrackerItemResult(value.result);
    if (value.op === "filters")
      return isTrackerFilterOptions(value.result);
    return false;
  };
  var createGuestTrackerReadClient = ({ envelope, nextId, send }) => {
    const call = async (payload) => {
      const answer = await send({ ...envelope, type: "tracker", id: nextId(), payload });
      if (!isGuestTrackerResult(answer, payload.op)) {
        throw new HostRequestError("HOST_REJECTED", "Host did not return tracker data.");
      }
      return answer;
    };
    return {
      list: async (options = {}) => {
        const answer = await call({ op: "list", options: clampListOptions(options) });
        if (answer.op !== "list")
          throw new HostRequestError("HOST_REJECTED", "Host did not return tracker items.");
        return answer.result;
      },
      get: async (id) => {
        const answer = await call({ op: "get", id: readTrackerText(id, GUEST_TRACKER_ID_MAX, "Item id") });
        if (answer.op !== "get")
          throw new HostRequestError("HOST_REJECTED", "Host did not return the tracker item.");
        return answer.result;
      },
      filters: async () => {
        const answer = await call({ op: "filters" });
        if (answer.op !== "filters")
          throw new HostRequestError("HOST_REJECTED", "Host did not return tracker filters.");
        return answer.result;
      }
    };
  };

  // node_modules/@openchamber/sdk/dist/host.js
  var isKeyEvent = (event) => ("key" in event) && ("metaKey" in event) && ("ctrlKey" in event);
  var isSaveShortcut = (event) => (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s";
  var rejectBadPath = () => Promise.reject(new HostRequestError("BAD_PATH", 'Request path must start with "/" and stay on the declared origin.'));
  var rejectBadFilePath = () => Promise.reject(new HostRequestError("BAD_PATH", `File path must be 1 to ${GUEST_FILE_PATH_MAX} characters without NUL or backslash.`));
  var deviceStorageScope = (options) => {
    if (options === undefined)
      return;
    if (Object(options) !== options || Array.isArray(options) || options.scope !== undefined && options.scope !== "instance" && options.scope !== "device") {
      throw new HostRequestError("HOST_REJECTED", 'Storage scope must be "instance" or "device".');
    }
    return options.scope === "device" ? "device" : undefined;
  };
  var nextId = (n) => {
    n.value += 1;
    return `oc-${n.value}`;
  };
  var connectHost = (options = {}) => {
    const target = options.target ?? ("window" in globalThis ? window : null);
    if (!target) {
      throw new HostRequestError("HOST_UNAVAILABLE", "No window. connectHost runs in a browser frame.");
    }
    const acceptSource = options.acceptSource ?? ((source) => source === target.parent);
    const requestTimeoutMs = options.requestTimeoutMs ?? GUEST_REQUEST_TIMEOUT_MS;
    const trackerTimeoutMs = options.trackerTimeoutMs ?? GUEST_TRACKER_TIMEOUT_MS;
    const readyListeners = new Set;
    const directoryListeners = new Set;
    const sessionListeners = new Set;
    const lifecycleListeners = new Set;
    const connectionListeners = new Set;
    const settingsListeners = new Set;
    const itemListeners = new Set;
    const blockListeners = new Set;
    const serviceEventListeners = new Set;
    const statusControlListeners = new Set;
    const popoverClosedListeners = new Set;
    const lateGenerateListeners = new Set;
    const unclaimedLateGenerate = [];
    let resolveHandler = null;
    let actionHandler = null;
    const fileOpenListeners = new Set;
    const fileSavedListeners = new Set;
    let fileSnapshotHandler = null;
    let lastFile = null;
    let saveShortcutInstalled = false;
    const pending = new Map;
    const workspaceListeners = new Map;
    const shellsListeners = new Map;
    let disposed = false;
    const ids = { value: 0 };
    let lastReady = null;
    let lastLifecycle = null;
    let popoverPointerActive = false;
    let popoverFocusActive = false;
    let popoverActivityReported = null;
    const lifecycleFromSession = (session) => {
      if (!session)
        return null;
      return {
        sessionId: session.id,
        phase: session.busy ? "started" : "completed"
      };
    };
    const post = (message) => {
      target.parent.postMessage(message, "*");
    };
    const listenForLateGenerate = () => {
      if (disposed || target.parent === target || lateGenerateListeners.size === 0 || lastReady?.features?.lateGenerateResults !== true)
        return;
      post({ channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION, type: "generate-late-listen" });
    };
    const emit = (listeners, value) => {
      for (const listener of listeners) {
        try {
          listener(value);
        } catch (error) {
          console.error(error);
        }
      }
    };
    const onMessage = (event) => {
      if (!(event instanceof MessageEvent))
        return;
      if (!acceptSource(event.source))
        return;
      const message = readHostMessage(event.data);
      if (!message)
        return;
      if (message.type === "workspace") {
        const listener = workspaceListeners.get(message.payload.subscriptionId);
        if (listener)
          emit([listener], message.payload.snapshot);
        return;
      }
      if (message.type === "shells") {
        const listener = shellsListeners.get(message.payload.subscriptionId);
        if (listener)
          emit([listener], message.payload.snapshot);
        return;
      }
      if (message.type === "knowledge" || message.type === "workflow-runs")
        return readers.push(message);
      if (message.type === "opencode-plugin-options")
        return opencodePluginOptions.push(message);
      if (message.type === "microphone-audio" || message.type === "microphone-ended") {
        microphone.handleMessage(message);
        return;
      }
      if (message.type === "ready") {
        lastReady = message.payload;
        lastLifecycle = lifecycleFromSession(message.payload.session);
        pageDirty.onReady(message.payload.features?.pageDirtyGuard === true);
        emit(readyListeners, message.payload);
        emit(directoryListeners, message.payload.directory);
        emit(sessionListeners, message.payload.session);
        if (lastLifecycle) {
          emit(lifecycleListeners, lastLifecycle);
        }
        emit(connectionListeners, message.payload.connection);
        emit(settingsListeners, message.payload.settings);
        emit(itemListeners, message.payload.item);
        if (message.payload.block)
          emit(blockListeners, message.payload.block);
        listenForLateGenerate();
        return;
      }
      if (message.type === "service-event") {
        emit(serviceEventListeners, message.payload);
        return;
      }
      if (message.type === "generate-late") {
        if (lateGenerateListeners.size === 0)
          unclaimedLateGenerate.push(message.payload);
        else
          emit(lateGenerateListeners, message.payload);
        return;
      }
      if (message.type === "directory") {
        if (lastReady) {
          lastReady = { ...lastReady, directory: message.payload.directory };
        }
        emit(directoryListeners, message.payload.directory);
        return;
      }
      if (message.type === "session") {
        if (lastReady) {
          lastReady = { ...lastReady, session: message.payload.session };
        }
        if (!message.payload.session) {
          lastLifecycle = null;
        } else if (lastLifecycle?.sessionId !== message.payload.session.id) {
          lastLifecycle = lifecycleFromSession(message.payload.session);
        }
        emit(sessionListeners, message.payload.session);
        return;
      }
      if (message.type === "session-lifecycle") {
        lastLifecycle = message.payload;
        emit(lifecycleListeners, message.payload);
        return;
      }
      if (message.type === "connection") {
        if (lastReady) {
          lastReady = { ...lastReady, connection: message.payload.connection };
        }
        emit(connectionListeners, message.payload.connection);
        return;
      }
      if (message.type === "settings") {
        if (lastReady) {
          lastReady = { ...lastReady, settings: message.payload.settings };
        }
        emit(settingsListeners, message.payload.settings);
        return;
      }
      if (message.type === "item") {
        if (lastReady) {
          lastReady = { ...lastReady, item: message.payload.item };
        }
        emit(itemListeners, message.payload.item);
        const receipt = event.ports[0];
        receipt?.postMessage(null);
        receipt?.close();
        return;
      }
      if (message.type === "status-control-event") {
        emit(statusControlListeners, message.payload);
        return;
      }
      if (message.type === "popover-closed") {
        emit(popoverClosedListeners, message.payload);
        return;
      }
      if (message.type === "action") {
        const answer = (payload) => {
          if (!disposed)
            post({
              channel: OPENCHAMBER_SDK_CHANNEL,
              v: OPENCHAMBER_SDK_API_VERSION,
              type: "action-result",
              id: message.id,
              payload
            });
        };
        const handler = actionHandler;
        if (!handler) {
          answer({ ok: false, error: "This extension does not handle background actions." });
          return;
        }
        Promise.resolve().then(() => handler(message.payload)).then(() => answer({ ok: true }), (error) => {
          const text = (error instanceof Error ? error.message : String(error)).trim();
          answer({ ok: false, error: (text || "Action failed.").slice(0, GUEST_RESOLVE_ERROR_MAX) });
        });
        return;
      }
      if (message.type === "file-open") {
        const next = message.payload;
        if (lastFile && sameFileEditorDocument(lastFile, next))
          return;
        lastFile = next;
        emit(fileOpenListeners, message.payload);
        return;
      }
      if (message.type === "file-saved") {
        emit(fileSavedListeners, message.payload.version);
        return;
      }
      if (message.type === "file-snapshot") {
        const answer = (payload) => {
          if (!disposed)
            post({
              channel: OPENCHAMBER_SDK_CHANNEL,
              v: OPENCHAMBER_SDK_API_VERSION,
              type: "file-snapshot-result",
              id: message.id,
              payload
            });
        };
        const fail = (text) => answer({ error: (text.trim() || "Could not read the edited file.").slice(0, GUEST_RESOLVE_ERROR_MAX) });
        const handler = fileSnapshotHandler;
        if (!handler) {
          fail("This extension does not edit files.");
          return;
        }
        Promise.resolve().then(() => handler(message.payload.purpose)).then((snapshot) => {
          if (fileEditorPayloadSize(snapshot) > GUEST_FILE_EDITOR_CONTENT_MAX) {
            fail(`The file is over ${GUEST_FILE_EDITOR_CONTENT_MAX} ${"bytes" in snapshot ? "bytes" : "characters"}.`);
            return;
          }
          if (snapshot.version.length > GUEST_FILE_EDITOR_VERSION_MAX) {
            fail(`The snapshot version is over ${GUEST_FILE_EDITOR_VERSION_MAX} characters.`);
            return;
          }
          answer({ snapshot: "bytes" in snapshot ? { bytes: snapshot.bytes, version: snapshot.version } : { content: snapshot.content, version: snapshot.version } });
        }, (error) => fail(error instanceof Error ? error.message : String(error)));
        return;
      }
      if (message.type === "resolve") {
        const answer = (payload) => {
          post({
            channel: OPENCHAMBER_SDK_CHANNEL,
            v: OPENCHAMBER_SDK_API_VERSION,
            type: "resolve-result",
            id: message.id,
            payload
          });
        };
        const handler = resolveHandler;
        if (!handler) {
          answer({ error: "This extension does not resolve commands." });
          return;
        }
        Promise.resolve().then(() => handler(message.payload)).then((item) => answer({ item: item ? clampAttachRequest(item) : null }), (error) => {
          const text = (error instanceof Error ? error.message : String(error)).trim();
          answer({ error: (text || "Command failed.").slice(0, GUEST_RESOLVE_ERROR_MAX) });
        });
        return;
      }
      const waiter = pending.get(message.id);
      if (!waiter)
        return;
      clearTimeout(waiter.timer);
      pending.delete(message.id);
      if (message.ok) {
        waiter.resolve(message.payload);
        return;
      }
      waiter.reject(new HostRequestError(message.code, message.error));
    };
    const send = (message, timeoutMs = requestTimeoutMs) => {
      if (disposed || target.parent === target) {
        return Promise.reject(new HostRequestError("HOST_UNAVAILABLE", "No host frame. This page is not in an iframe."));
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(message.id);
          reject(new HostRequestError("HOST_TIMEOUT", "Host did not answer in time."));
        }, timeoutMs);
        pending.set(message.id, { resolve, reject, timer });
        post(message);
      });
    };
    const request = (message) => send(message).then(() => {
      return;
    });
    const envelope = { channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION };
    const notify = (message) => {
      if (!disposed && target.parent !== target)
        post(message);
    };
    const pageDirty = createPageDirtyClient({ envelope, canPost: () => !disposed && target.parent !== target, hasReady: () => lastReady !== null, isSupported: () => lastReady?.features?.pageDirtyGuard === true, post: notify });
    const requestFileSave = () => notify({ ...envelope, type: "file-save" });
    const microphone = createGuestMicrophoneHost({
      isEnabled: () => lastReady?.features?.microphone === true,
      envelope,
      nextId: () => nextId(ids),
      send,
      postClose: () => {
        if (!disposed && target.parent !== target)
          post({ ...envelope, type: "microphone-close", id: nextId(ids) });
      }
    });
    const onSaveShortcut = (event) => {
      if (!isKeyEvent(event) || !isSaveShortcut(event))
        return;
      event.preventDefault();
      requestFileSave();
    };
    const onPopoverEscape = guestPopoverEscapeHandler(() => lastReady, (id) => {
      closePopover(id, "escape").catch(() => {
        return;
      });
    });
    const reportPopoverActivity = () => {
      const popover = lastReady?.surface === "popover" ? lastReady.popover : undefined;
      if (!popover)
        return;
      const active = popoverPointerActive || popoverFocusActive;
      if (popoverActivityReported === active)
        return;
      popoverActivityReported = active;
      setPopoverAnchorActive(popover.id, active).catch(() => {
        return;
      });
    };
    const onPopoverPointerOver = () => {
      if (lastReady?.surface !== "popover" || popoverPointerActive)
        return;
      popoverPointerActive = true;
      reportPopoverActivity();
    };
    const onPopoverPointerOut = (event) => {
      if (lastReady?.surface !== "popover" || event.relatedTarget !== null || !popoverPointerActive)
        return;
      popoverPointerActive = false;
      reportPopoverActivity();
    };
    const onPopoverFocus = () => {
      if (lastReady?.surface !== "popover" || popoverFocusActive)
        return;
      popoverFocusActive = true;
      reportPopoverActivity();
    };
    const onPopoverBlur = () => {
      if (lastReady?.surface !== "popover" || !popoverFocusActive)
        return;
      popoverFocusActive = false;
      reportPopoverActivity();
    };
    const subscribeWorkspace = async (query, listener) => {
      if (query.kind !== "projects")
        requireIdentity(query.projectId);
      const subscriptionId = nextId(ids);
      workspaceListeners.set(subscriptionId, listener);
      try {
        await request({ ...envelope, type: "workspace-subscribe", id: nextId(ids), payload: { subscriptionId, query } });
      } catch (error) {
        workspaceListeners.delete(subscriptionId);
        if (!disposed)
          post({ ...envelope, type: "workspace-unsubscribe", id: nextId(ids), payload: { subscriptionId } });
        throw error;
      }
      return () => {
        if (!workspaceListeners.delete(subscriptionId) || disposed)
          return;
        post({ ...envelope, type: "workspace-unsubscribe", id: nextId(ids), payload: { subscriptionId } });
      };
    };
    const subscribeShells = async (scope, listener) => {
      if (scope.kind === "session")
        requireIdentity(scope.sessionId);
      if (scope.kind === "project")
        requireIdentity(scope.projectId);
      const subscriptionId = nextId(ids);
      shellsListeners.set(subscriptionId, listener);
      try {
        await request({ ...envelope, type: "shells-subscribe", id: nextId(ids), payload: { subscriptionId, scope } });
      } catch (error) {
        shellsListeners.delete(subscriptionId);
        if (!disposed)
          post({ ...envelope, type: "shells-unsubscribe", id: nextId(ids), payload: { subscriptionId } });
        throw error;
      }
      return () => {
        if (!shellsListeners.delete(subscriptionId) || disposed)
          return;
        post({ ...envelope, type: "shells-unsubscribe", id: nextId(ids), payload: { subscriptionId } });
      };
    };
    const storage = async (payload) => {
      if ("key" in payload && (payload.key.length === 0 || payload.key.length > GUEST_STORAGE_KEY_MAX)) {
        throw new HostRequestError("HOST_REJECTED", "Storage key must contain 1 to 128 characters.");
      }
      if (payload.op === "set" && !isJsonValue(payload.value)) {
        throw new HostRequestError("HOST_REJECTED", "Storage values must be JSON.");
      }
      if (payload.op === "set" && new TextEncoder().encode(JSON.stringify(payload.value)).length > GUEST_STORAGE_VALUE_BYTES) {
        throw new HostRequestError("HOST_REJECTED", "Storage value exceeds 64 KiB.");
      }
      if (payload.scope === "device" && lastReady?.features?.deviceStorage !== true) {
        throw new HostRequestError("UNSUPPORTED", "This host does not support device storage.");
      }
      const result = await send({ ...envelope, type: "storage", id: nextId(ids), payload });
      if (!result || !("storage" in result) || result.op !== payload.op)
        throw new HostRequestError("HOST_REJECTED", "Host did not return storage data.");
      return result;
    };
    const closePopover = (id, reason) => lastReady?.features?.popovers !== true && !(lastReady?.surface === "popover" && lastReady.popover?.id === id) && guestPopoverBlockName(lastReady) !== id ? Promise.reject(new HostRequestError("UNSUPPORTED", "This host does not support popovers.")) : request({ ...envelope, type: "popover-close", id: nextId(ids), payload: reason ? { id, reason } : { id } });
    const setPopoverAnchorActive = (id, active) => lastReady?.features?.popovers !== true && !(lastReady?.surface === "popover" && lastReady.popover?.id === id) ? Promise.reject(new HostRequestError("UNSUPPORTED", "This host does not support popovers.")) : request({ ...envelope, type: "popover-anchor", id: nextId(ids), payload: { id, active } });
    const readers = guestReadCalls({ send, post, emit, nextId: () => nextId(ids), isDisposed: () => disposed });
    const opencodePluginOptions = guestOpenCodePluginOptionsCalls({ send, emit, nextId: () => nextId(ids), refuse: (code, message) => Promise.reject(new HostRequestError(code, message)), hostSupportsOptions: () => lastReady?.features?.opencodePluginOptions === true });
    target.addEventListener("message", onMessage);
    post({ ...envelope, type: "hello" });
    target.addEventListener("keydown", onPopoverEscape, true);
    target.addEventListener("pointerover", onPopoverPointerOver);
    target.addEventListener("pointermove", onPopoverPointerOver);
    target.addEventListener("pointerout", onPopoverPointerOut);
    target.addEventListener("focus", onPopoverFocus);
    target.addEventListener("blur", onPopoverBlur);
    return {
      onAction: (handler) => {
        actionHandler = handler;
        return () => {
          if (actionHandler === handler)
            actionHandler = null;
        };
      },
      ...guestWorkspaceCalls(send, () => nextId(ids), requireIdentity, (message) => Promise.reject(new HostRequestError("HOST_REJECTED", message))),
      onProjects: (listener) => subscribeWorkspace({ kind: "projects" }, (snapshot) => {
        if (snapshot.kind === "projects")
          listener(snapshot);
      }),
      onWorktrees: (projectId, listener) => subscribeWorkspace({ kind: "worktrees", projectId }, (snapshot) => {
        if (snapshot.kind === "worktrees")
          listener(snapshot);
      }),
      onSessions: (projectId, listener) => subscribeWorkspace({ kind: "sessions", projectId }, (snapshot) => {
        if (snapshot.kind === "sessions")
          listener(snapshot);
      }),
      onRunningShells: (scope, listener) => subscribeShells(scope, listener),
      ...readers.calls,
      readShellOutput: async (shellId, options) => {
        requireIdentity(shellId, GUEST_SHELL_ID_MAX);
        const cursor = options?.cursor;
        if (cursor !== undefined && (!Number.isInteger(cursor) || cursor < 0)) {
          throw new HostRequestError("HOST_REJECTED", "Shell output cursor must be a non-negative integer.");
        }
        const tailBytes = options?.tailBytes;
        if (tailBytes !== undefined && (!Number.isInteger(tailBytes) || tailBytes < 1 || tailBytes > GUEST_SHELL_OUTPUT_TAIL_MAX)) {
          throw new HostRequestError("HOST_REJECTED", `Shell output tailBytes must be an integer between 1 and ${GUEST_SHELL_OUTPUT_TAIL_MAX}.`);
        }
        const result = await send({ ...envelope, type: "shell-output", id: nextId(ids), payload: { shellId, cursor, tailBytes } });
        const output = result;
        if (!output || typeof output.output !== "string" || !Number.isFinite(output.cursor)) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return shell output.");
        }
        return output;
      },
      stopShell: async (shellId) => {
        requireIdentity(shellId, GUEST_SHELL_ID_MAX);
        const result = await send({ ...envelope, type: "shell-stop", id: nextId(ids), payload: { shellId } });
        if (result?.stopped !== true)
          throw new HostRequestError("HOST_REJECTED", "Host did not stop the shell.");
        return { stopped: true };
      },
      openSession: async (sessionId, options) => {
        requireIdentity(sessionId);
        await request({ ...envelope, type: "open-session", id: nextId(ids), payload: { sessionId, messageId: options?.messageId } });
      },
      storage: {
        get: async (key, options) => {
          const scope = deviceStorageScope(options);
          const payload = { op: "get", key };
          if (scope)
            payload.scope = scope;
          const result = await storage(payload);
          return result.op === "get" && result.found ? result.value : undefined;
        },
        set: async (key, value, options) => {
          const scope = deviceStorageScope(options);
          const payload = { op: "set", key, value };
          if (scope)
            payload.scope = scope;
          await storage(payload);
        },
        delete: async (key, options) => {
          const scope = deviceStorageScope(options);
          const payload = { op: "delete", key };
          if (scope)
            payload.scope = scope;
          await storage(payload);
        },
        keys: async (options) => {
          const scope = deviceStorageScope(options);
          const payload = { op: "keys" };
          if (scope)
            payload.scope = scope;
          const result = await storage(payload);
          if (result.op !== "keys")
            throw new HostRequestError("HOST_REJECTED", "Expected storage keys.");
          return result.keys;
        }
      },
      ...guestReadyCalls(readyListeners, () => lastReady),
      onDirectory: (listener) => {
        directoryListeners.add(listener);
        if (lastReady)
          listener(lastReady.directory);
        return () => {
          directoryListeners.delete(listener);
        };
      },
      onSession: (listener) => {
        sessionListeners.add(listener);
        if (lastReady)
          listener(lastReady.session);
        return () => {
          sessionListeners.delete(listener);
        };
      },
      onSessionLifecycle: (listener) => {
        lifecycleListeners.add(listener);
        if (lastLifecycle)
          listener(lastLifecycle);
        return () => {
          lifecycleListeners.delete(listener);
        };
      },
      onConnection: (listener) => {
        connectionListeners.add(listener);
        if (lastReady)
          listener(lastReady.connection);
        return () => {
          connectionListeners.delete(listener);
        };
      },
      onSettings: (listener) => {
        settingsListeners.add(listener);
        if (lastReady)
          listener(lastReady.settings);
        return () => {
          settingsListeners.delete(listener);
        };
      },
      onItem: (listener) => {
        itemListeners.add(listener);
        if (lastReady)
          listener(lastReady.item);
        return () => {
          itemListeners.delete(listener);
        };
      },
      onBlock: (listener) => {
        blockListeners.add(listener);
        if (lastReady?.block)
          listener(lastReady.block);
        return () => {
          blockListeners.delete(listener);
        };
      },
      onServiceEvent: (listener) => {
        serviceEventListeners.add(listener);
        return () => {
          serviceEventListeners.delete(listener);
        };
      },
      onStatusControl: (listener) => {
        statusControlListeners.add(listener);
        return () => {
          statusControlListeners.delete(listener);
        };
      },
      onPopoverClosed: (listener) => {
        popoverClosedListeners.add(listener);
        return () => {
          popoverClosedListeners.delete(listener);
        };
      },
      setStatusControls: (controls) => {
        if (lastReady?.features?.statusControls !== true) {
          return Promise.reject(new HostRequestError("UNSUPPORTED", "This host does not support status controls."));
        }
        if (!isGuestStatusControls(controls)) {
          return Promise.reject(new HostRequestError("HOST_REJECTED", "Status controls must have unique bounded ids and valid selected options."));
        }
        return request({ ...envelope, type: "status-controls", id: nextId(ids), payload: { controls } });
      },
      openPopover: (payload) => {
        if (lastReady?.features?.popovers !== true) {
          return Promise.reject(new HostRequestError("UNSUPPORTED", "This host does not support popovers."));
        }
        if (!isGuestPopoverRequest(payload)) {
          return Promise.reject(new HostRequestError("HOST_REJECTED", "Popover requests need bounded geometry and JSON data."));
        }
        return request({ ...envelope, type: "popover-open", id: nextId(ids), payload });
      },
      closePopover,
      setPopoverAnchorActive,
      onResolve: (handler) => {
        resolveHandler = handler;
        return () => {
          if (resolveHandler === handler)
            resolveHandler = null;
        };
      },
      toast: (payload) => {
        const message = payload.message.trim();
        if (!message || message.length > GUEST_TOAST_MAX) {
          return Promise.reject(new HostRequestError("HOST_REJECTED", `Toast message must contain 1 to ${GUEST_TOAST_MAX} characters.`));
        }
        if (payload.copy && payload.copy !== true && (!payload.copy.text.length || payload.copy.text.length > GUEST_CLIPBOARD_TEXT_MAX)) {
          return Promise.reject(new HostRequestError("HOST_REJECTED", `Toast copy text must contain 1 to ${GUEST_CLIPBOARD_TEXT_MAX} characters.`));
        }
        return request({
          channel: OPENCHAMBER_SDK_CHANNEL,
          v: OPENCHAMBER_SDK_API_VERSION,
          type: "toast",
          id: nextId(ids),
          payload: { ...payload, message }
        });
      },
      openUrl: (url) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "open-url",
        id: nextId(ids),
        payload: { url }
      }),
      ...guestNavigationCalls(request, () => nextId(ids), (message) => Promise.reject(new HostRequestError("HOST_REJECTED", message))),
      answerBlock: (text) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "block-answer",
        id: nextId(ids),
        payload: { text: text.trim().slice(0, GUEST_BLOCK_ANSWER_MAX) }
      }),
      writeClipboard: (text) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "clipboard-write",
        id: nextId(ids),
        payload: { text }
      }),
      compose: (payload) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "compose",
        id: nextId(ids),
        payload
      }),
      attach: (payload) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "attach",
        id: nextId(ids),
        payload: clampAttachRequest(payload)
      }),
      startSession: async (payload) => {
        if (payload.projectId !== undefined)
          requireIdentity(payload.projectId);
        const worktree = payload.worktree;
        if (worktree && worktree !== true) {
          if (worktree.kind === "existing")
            requireIdentity(worktree.directory);
          else {
            if (worktree.name !== undefined)
              requireIdentity(worktree.name, 200);
            if (worktree.baseBranch !== undefined)
              requireIdentity(worktree.baseBranch, 200);
          }
        }
        const result = await send({
          channel: OPENCHAMBER_SDK_CHANNEL,
          v: OPENCHAMBER_SDK_API_VERSION,
          type: "start-session",
          id: nextId(ids),
          payload: clampStartSessionRequest(payload)
        }, options.requestTimeoutMs ?? 180000);
        if (!isStartSessionResult(result)) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return a session.");
        }
        return result;
      },
      prompt: (payload) => send({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "prompt",
        id: nextId(ids),
        payload: clampPromptRequest(payload)
      }).then((result) => {
        if (!isPromptResult(result)) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return a prompt result.");
        }
        return result;
      }),
      ...guestSessionLinkCalls(request, () => nextId(ids), (code, message) => Promise.reject(new HostRequestError(code, message)), () => lastReady?.features?.sessionLinks === true),
      ...guestModelPickerCalls(send, () => nextId(ids), (code, message) => Promise.reject(new HostRequestError(code, message)), () => lastReady?.features?.modelPicker === true),
      ...guestNotifyCalls(send, () => nextId(ids), (code, message) => Promise.reject(new HostRequestError(code, message)), () => lastReady?.features?.notify === true),
      ...guestStatusSummaryCalls(request, () => nextId(ids), (code, message) => Promise.reject(new HostRequestError(code, message)), () => lastReady?.features?.statusSummary === true ? lastReady.statusScope : undefined),
      ...opencodePluginOptions.calls,
      close: () => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "close",
        id: nextId(ids)
      }),
      oauthStart: () => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "oauth-start",
        id: nextId(ids)
      }),
      oauthDisconnect: () => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "oauth-disconnect",
        id: nextId(ids)
      }),
      request: (payload) => (isGuestRequestPath(payload.path) ? send({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "request",
        id: nextId(ids),
        payload
      }) : rejectBadPath()).then((result) => {
        if (!isGuestRequestResult(result)) {
          throw new HostRequestError("HOST_REJECTED", "Host request result was empty.");
        }
        return result;
      }),
      serviceRequest: guestServiceRequestCall(send, () => nextId(ids), (code, message) => Promise.reject(new HostRequestError(code, message)), rejectBadPath, () => lastReady?.features?.serviceBytes === true),
      serviceStatus: () => send({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "service-status",
        id: nextId(ids)
      }).then((result) => {
        if (!isServiceStatusResult(result)) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return service status.");
        }
        return result;
      }),
      tracker: createGuestTrackerReadClient({
        envelope,
        nextId: () => nextId(ids),
        send: (message) => send(message, trackerTimeoutMs)
      }),
      readFile: (path) => (isGuestFilePath(path) ? send({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "file-read",
        id: nextId(ids),
        payload: { path }
      }) : rejectBadFilePath()).then((result) => {
        if (!isFileReadResult(result)) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return file content.");
        }
        return result;
      }),
      writeFile: (path, content) => {
        if (!isGuestFilePath(path)) {
          return rejectBadFilePath();
        }
        if (content.length > GUEST_FILE_CONTENT_MAX) {
          return Promise.reject(new HostRequestError("FILE_TOO_LARGE", `Content is over ${GUEST_FILE_CONTENT_MAX} characters.`));
        }
        return send({
          channel: OPENCHAMBER_SDK_CHANNEL,
          v: OPENCHAMBER_SDK_API_VERSION,
          type: "file-write",
          id: nextId(ids),
          payload: { path, content }
        }).then((result) => {
          if (!isFileWriteResult(result)) {
            throw new HostRequestError("HOST_REJECTED", "Host did not confirm the write.");
          }
          return result;
        });
      },
      listDir: (path) => (isGuestFilePath(path) ? send({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "file-list",
        id: nextId(ids),
        payload: { path }
      }) : rejectBadFilePath()).then((result) => {
        if (!isFileListResult(result)) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return directory entries.");
        }
        return result;
      }),
      stat: (path) => (isGuestFilePath(path) ? send({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "file-stat",
        id: nextId(ids),
        payload: { path }
      }) : rejectBadFilePath()).then((result) => {
        if (!isFileStatResult(result)) {
          throw new HostRequestError("HOST_REJECTED", "Host did not return file status.");
        }
        return result;
      }),
      generate: (input) => {
        const prompt = input.prompt.trim();
        const system = input.system?.trim();
        if (prompt.length === 0 || prompt.length > GUEST_GENERATE_PROMPT_MAX) {
          return Promise.reject(new HostRequestError("HOST_REJECTED", `Prompt must be 1 to ${GUEST_GENERATE_PROMPT_MAX} characters.`));
        }
        if (system !== undefined && (system.length === 0 || system.length > GUEST_GENERATE_SYSTEM_MAX)) {
          return Promise.reject(new HostRequestError("HOST_REJECTED", `System prompt must be 1 to ${GUEST_GENERATE_SYSTEM_MAX} characters.`));
        }
        const maxOutputTokens = input.maxOutputTokens === undefined ? undefined : Math.min(GUEST_GENERATE_OUTPUT_TOKENS_MAX, Math.max(1, Math.floor(input.maxOutputTokens)));
        if (maxOutputTokens !== undefined && !Number.isFinite(maxOutputTokens)) {
          return Promise.reject(new HostRequestError("HOST_REJECTED", "maxOutputTokens must be a number."));
        }
        const payload = { prompt };
        if (system !== undefined)
          payload.system = system;
        if (maxOutputTokens !== undefined)
          payload.maxOutputTokens = maxOutputTokens;
        return send({
          channel: OPENCHAMBER_SDK_CHANNEL,
          v: OPENCHAMBER_SDK_API_VERSION,
          type: "generate",
          id: nextId(ids),
          payload
        }, options.requestTimeoutMs ?? GUEST_GENERATE_TIMEOUT_MS).then((result) => {
          if (!isGenerateResult(result)) {
            throw new HostRequestError("HOST_REJECTED", "Host did not return generated text.");
          }
          return result;
        });
      },
      onLateGenerateResult: (listener) => {
        lateGenerateListeners.add(listener);
        for (const result of unclaimedLateGenerate.splice(0))
          emit([listener], result);
        listenForLateGenerate();
        return () => {
          lateGenerateListeners.delete(listener);
        };
      },
      openMicrophone: microphone.open,
      setBadge: (count) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "badge",
        id: nextId(ids),
        payload: { count: clampBadgeCount(count) }
      }),
      setHeight: (height) => request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: "resize",
        id: nextId(ids),
        payload: { height: clampFrameHeight(height) }
      }),
      onFileOpen: (listener) => {
        fileOpenListeners.add(listener);
        if (!saveShortcutInstalled) {
          saveShortcutInstalled = true;
          target.addEventListener("keydown", onSaveShortcut, true);
        }
        if (lastFile)
          listener(lastFile);
        return () => {
          fileOpenListeners.delete(listener);
        };
      },
      onFileSnapshot: (handler) => {
        fileSnapshotHandler = handler;
        return () => {
          if (fileSnapshotHandler === handler)
            fileSnapshotHandler = null;
        };
      },
      onFileSaved: (listener) => {
        fileSavedListeners.add(listener);
        return () => {
          fileSavedListeners.delete(listener);
        };
      },
      reportFileChange: (change) => notify({ ...envelope, type: "file-change", payload: { dirty: change.dirty, edited: change.edited } }),
      requestFileSave,
      reportFileUnsupported: () => notify({ ...envelope, type: "file-unsupported" }),
      reportPageDirty: pageDirty.report,
      dispose: () => {
        pageDirty.dispose();
        for (const subscriptionId of workspaceListeners.keys())
          post({ ...envelope, type: "workspace-unsubscribe", id: nextId(ids), payload: { subscriptionId } });
        workspaceListeners.clear();
        for (const subscriptionId of shellsListeners.keys())
          post({ ...envelope, type: "shells-unsubscribe", id: nextId(ids), payload: { subscriptionId } });
        shellsListeners.clear();
        readers.dispose();
        opencodePluginOptions.dispose();
        microphone.release();
        disposed = true;
        resolveHandler = null;
        actionHandler = null;
        fileSnapshotHandler = null;
        fileOpenListeners.clear();
        fileSavedListeners.clear();
        if (saveShortcutInstalled)
          target.removeEventListener("keydown", onSaveShortcut, true);
        target.removeEventListener("message", onMessage);
        target.removeEventListener("keydown", onPopoverEscape, true);
        target.removeEventListener("pointerover", onPopoverPointerOver);
        target.removeEventListener("pointermove", onPopoverPointerOver);
        target.removeEventListener("pointerout", onPopoverPointerOut);
        target.removeEventListener("focus", onPopoverFocus);
        target.removeEventListener("blur", onPopoverBlur);
        for (const waiter of pending.values()) {
          clearTimeout(waiter.timer);
          waiter.reject(new HostRequestError("HOST_UNAVAILABLE", "Host client was disposed."));
        }
        pending.clear();
        readyListeners.clear();
        directoryListeners.clear();
        sessionListeners.clear();
        lifecycleListeners.clear();
        connectionListeners.clear();
        settingsListeners.clear();
        itemListeners.clear();
        blockListeners.clear();
        serviceEventListeners.clear();
        statusControlListeners.clear();
        popoverClosedListeners.clear();
        lateGenerateListeners.clear();
        unclaimedLateGenerate.length = 0;
      }
    };
  };
  // node_modules/@openchamber/sdk/dist/service-providers.js
  var BROWSER_CONTROL_ACTIONS = [
    "browser.open",
    "browser.snapshot",
    "browser.click",
    "browser.type",
    "browser.select",
    "browser.scroll",
    "browser.back",
    "browser.forward",
    "browser.inspect",
    "browser.capture",
    "browser.resize",
    "browser.close"
  ];
  var BROWSER_PROVIDER_IDLE_MS = 10 * 60000;
  var CONTROL_ACTIONS = new Set(BROWSER_CONTROL_ACTIONS);
  var SOURCE_CONTROL_PROVIDER_IDLE_MS = 10 * 60000;
  var NOTIFICATIONS_PROVIDER_IDLE_MS = 10 * 60000;
  var TRACKER_PROVIDER_IDLE_MS = 10 * 60000;
  var QUOTA_PROVIDER_IDLE_MS = 10 * 60000;
  // node_modules/@openchamber/sdk/dist/service-surface.js
  var SURFACE_CONTROLLERS = ["none", "agent", "user"];
  var CONTROLLERS = new Set(SURFACE_CONTROLLERS);
  // panel/src/main.js
  var host = connectHost();
  var app = document.getElementById("app");
  var PANEL_VERSION = "0.2.4";
  var MODE_LABEL = {
    skip: "Do nothing",
    add: "Only add what is new",
    overwrite: "Use the bundle, keep my other keys",
    replace: "Use only the bundle",
    merge: "Add new, overwrite the same name"
  };
  var MODE_LABEL_TREE = {
    skip: "Do nothing",
    add: "Only add new",
    merge: "Add new, overwrite the same name",
    replace: "Remove old, add new"
  };
  var MODE_HINT = {
    skip: "Nothing in this group changes.",
    add: "Items that already exist here keep their version.",
    overwrite: "A key both sides have takes the bundle value. Keys only here stay.",
    replace: "The bundle becomes the whole group. Items only here are gone.",
    merge: "Every bundle item is written. A shared name takes the bundle version."
  };
  var EXPORT_GROUPS = [
    ["settings", "OpenChamber settings (settings.json, preferences.json)"],
    ["mcp", "MCP servers"],
    ["opencode", "OpenCode config, other keys (providers, models, permissions)"],
    ["skills", "Skills"],
    ["agents", "Agents"],
    ["commands", "Commands"],
    ["instructions", "Global instructions (AGENTS.md)"]
  ];
  var state = {
    inventory: null,
    bundle: null,
    decisions: {},
    exportGroups: new Set(EXPORT_GROUPS.map(([id]) => id)),
    includeSecrets: false,
    busy: false,
    armed: false,
    message: "",
    error: ""
  };
  function esc(text) {
    return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }
  async function call(path, body) {
    const answer = await host.serviceRequest({ method: "POST", path, body: JSON.stringify(body || {}) });
    const parsed = JSON.parse(answer.body || "{}");
    if (answer.status >= 400)
      throw new Error(parsed.error || `service answered ${answer.status}`);
    return parsed;
  }
  async function refresh(bundle) {
    state.inventory = await call("/inventory", { bundle: bundle || null });
    state.bundle = state.inventory.bundle || null;
    if (!state.bundle)
      state.decisions = {};
  }
  function groupCard(group) {
    const diff = state.bundle?.diff?.[group.id] || { added: [], conflict: [], onlyLocal: [] };
    const labels = group.kind === "tree" ? MODE_LABEL_TREE : MODE_LABEL;
    const modes = group.modes;
    const chosen = state.decisions[group.id] || "skip";
    const names = (list) => list.length ? `<ul class="names">${list.slice(0, 40).map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : "";
    const extra = group.id === "instructions" ? diff.added.length ? "Not on this instance yet." : diff.conflict.length ? "This instance already has one." : "The bundle carries none." : "";
    return `
    <div class="group">
      <header>
        <strong>${esc(group.label)}</strong>
        <span class="counts">${diff.added.length} new · ${diff.conflict.length} same · ${diff.onlyLocal.length} only here</span>
      </header>
      <div class="opts">
        ${modes.map((mode) => `<label><input type="radio" name="g-${group.id}" value="${mode}" ${mode === chosen ? "checked" : ""} />
              <span>${esc(labels[mode] || MODE_LABEL[mode])}<br /><small>${esc(MODE_HINT[mode] || "")}</small></span></label>`).join("")}
      </div>
      ${extra ? `<div class="note">${esc(extra)}</div>` : ""}
      ${names(diff.conflict)}
    </div>`;
  }
  function render() {
    const inv = state.inventory;
    if (!inv) {
      app.innerHTML = '<p class="sub">Starting the local service…</p>';
      return;
    }
    const bundle = state.bundle;
    app.innerHTML = `
    <h1>Config Sync <small style="font-weight:400;color:var(--muted)">v${PANEL_VERSION}</small></h1>
    <p class="sub">Move this instance's config to another instance. One decision per group.</p>

    <section>
      <h2>Export</h2>
      ${EXPORT_GROUPS.map(([id, label]) => `<label class="row"><input type="checkbox" data-export="${id}" ${state.exportGroups.has(id) ? "checked" : ""} />
          <span>${esc(label)}</span><span class="count">${esc(inv.local[id] ?? 0)}</span></label>`).join("")}
      <label class="row warn"><input type="checkbox" data-secrets ${state.includeSecrets ? "checked" : ""} />
        <span>Keep credential values (tokens, keys, passwords)</span></label>
      <div class="note">Writes a .zip file in <span class="mono">${esc(inv.root)}/</span>. Copy it to the other machine, into the same folder.</div>
      <div class="actions"><button class="primary" data-action="export" ${state.busy ? "disabled" : ""}>Export</button></div>
    </section>

    <section>
      <h2>Import</h2>
      ${inv.bundles.length ? `<label class="row"><span>Bundle</span></label>
             <select id="bundle-select">
               <option value="">Choose a bundle…</option>
               ${inv.bundles.map((b) => `<option value="${esc(b)}" ${bundle && bundle.path === b ? "selected" : ""}>${esc(b)}</option>`).join("")}
             </select>` : '<div class="note">No bundle found yet. Export one, or copy a bundle .zip into the export folder.</div>'}
      <div class="actions">
        <input type="text" id="bundle-path" placeholder="/home/openchamber/config-export/openchamber-config-….zip" value="${esc(bundle ? bundle.path : "")}" />
        <button data-action="read" ${state.busy ? "disabled" : ""}>Read</button>
      </div>
    </section>

    ${bundle ? `
    <section>
      <h2>What to bring over</h2>
      ${bundle.groups ? inv.groups.map((g) => bundle.groups[g.id] ? groupCard(g) : "").join("") : ""}
      <div class="note">A backup of this instance goes to <span class="mono">${esc(inv.root)}/openchamber-config-pre-import-…</span> before anything changes.</div>
      <div class="actions"><button class="${state.armed ? "primary" : ""}" data-action="apply" ${state.busy ? "disabled" : ""}>${state.armed ? "Confirm import" : "Apply import"}</button>
        ${state.armed ? `<button data-action="cancel" ${state.busy ? "disabled" : ""}>Cancel</button>` : ""}</div>
      ${!hasPicked() ? '<p class="note" id="pick-hint">Pick a mode above for at least one group.</p>' : ""}
      ${state.error || state.message ? `<p class="${state.error ? "err " : ""}result" id="import-status">${esc(state.error || state.message)}</p>` : ""}
    </section>` : ""}

    ${!bundle && state.error ? `<p class="err result">${esc(state.error)}</p>` : ""}
    ${!bundle && state.message ? `<p class="result">${esc(state.message)}</p>` : ""}
  `;
    bind();
  }
  function hasPicked() {
    return Object.values(state.decisions).some((mode) => mode && mode !== "skip");
  }
  function bind() {
    app.querySelectorAll("[data-export]").forEach((box) => {
      box.onchange = () => {
        const id = box.dataset.export;
        if (box.checked)
          state.exportGroups.add(id);
        else
          state.exportGroups.delete(id);
      };
    });
    const secrets = app.querySelector("[data-secrets]");
    if (secrets)
      secrets.onchange = () => state.includeSecrets = secrets.checked;
    app.querySelectorAll('input[type="radio"][name^="g-"]').forEach((radio) => {
      radio.onchange = () => {
        state.decisions[radio.name.slice(2)] = radio.value;
        const hint = app.querySelector("#pick-hint");
        if (hint)
          hint.hidden = hasPicked();
      };
    });
    const read = app.querySelector("#bundle-path");
    if (read)
      read.onchange = () => {};
    app.querySelectorAll("[data-action]").forEach((button) => {
      button.onclick = () => run(button.dataset.action);
    });
  }
  async function run(action) {
    console.log("[config-sync] action", action, "busy", state.busy);
    if (state.busy)
      return;
    state.error = "";
    state.message = "";
    if (action === "export") {
      state.busy = true;
      render();
      try {
        const include = Object.fromEntries(EXPORT_GROUPS.map(([id]) => [id, state.exportGroups.has(id)]));
        const result = await call("/export", { include, includeSecrets: state.includeSecrets });
        state.message = `Wrote ${result.dir} (${result.groups.length} groups, ${result.stripped.length} credential values left out).`;
        await refresh(result.dir);
      } catch (error) {
        state.error = String(error.message || error);
      }
      state.busy = false;
      render();
      return;
    }
    if (action === "read") {
      const input = app.querySelector("#bundle-path");
      const select = app.querySelector("#bundle-select");
      const chosen = (input?.value || "").trim() || select?.value || "";
      state.busy = true;
      render();
      try {
        await refresh(chosen);
        if (state.inventory.error)
          state.error = state.inventory.error;
        else if (!state.bundle)
          state.error = "That folder has no bundle.";
        else
          state.decisions = {};
      } catch (error) {
        state.error = String(error.message || error);
      }
      state.busy = false;
      render();
      return;
    }
    if (action === "cancel") {
      state.armed = false;
      render();
      return;
    }
    if (action === "apply") {
      const picked = Object.entries(state.decisions).filter(([, mode]) => mode && mode !== "skip");
      if (!picked.length) {
        state.error = "Choose a mode for at least one group.";
        render();
        return;
      }
      if (!state.armed) {
        state.armed = true;
        state.message = `Ready to apply ${picked.length} group(s) from ${state.bundle.path}. Click Confirm import.`;
        render();
        return;
      }
      state.armed = false;
      state.busy = true;
      render();
      try {
        const result = await call("/import", { bundle: state.bundle.path, decisions: state.decisions });
        const lines = Object.entries(result.results).map(([id, r]) => `${id}: ${r.mode} — +${r.added} added, ${r.updated} updated, ${r.removed} removed${r.error ? ` (${r.error})` : ""}`);
        state.message = `Backup: ${result.backup}
${lines.join(`
`)}
Reload OpenChamber (Ctrl+R) to see the new settings.`;
        host.toast({ kind: "success", message: "Config imported. Reload to see the changes." });
      } catch (error) {
        state.error = String(error.message || error);
      }
      state.busy = false;
      render();
    }
  }
  host.onReady((ctx) => {
    document.documentElement.dataset.theme = ctx.theme?.mode === "dark" ? "dark" : "light";
    if (!state.inventory) {
      refresh(null).catch((error) => state.error = String(error.message || error)).finally(render);
    }
  });
  render();
})();
