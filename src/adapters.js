/**
 * AI Chat Shrinker v2.3 - Site Adapters
 * Handles platform-specific DOM discovery, deduplication, native message IDs,
 * and canonical chat keys for persistent fold state (Idea A).
 */
(function () {
  if (window.AIShrinkerAdapters) return;

  function deduplicateTopLevel(elements) {
    const unique = [];
    const seen = new Set();
    for (const el of elements) {
      if (!el || seen.has(el)) continue;
      seen.add(el);
      unique.push(el);
    }
    // Remove elements that are nested inside another matched element
    return unique.filter((el) => {
      let parent = el.parentElement;
      while (parent) {
        if (seen.has(parent)) return false;
        parent = parent.parentElement;
      }
      return true;
    });
  }

  function findChatGPTMessages(root) {
    // ChatGPT now serves several DOM generations depending on account and rollout.
    // Prefer the visible conversation timeline when it exists; some builds render
    // a hidden presentation copy during navigation.
    const scope =
      root.querySelector('[data-app-action-timeline-scroll][role="region"]') ||
      root.querySelector('[data-thread-find-target="conversation"]') ||
      root.querySelector('[data-chatgpt-conversation-selection-target="true"]') ||
      root;

    const isPresentationCopy = (node) => Boolean(node.closest('[role="presentation"]'));

    // Current signed-in layout (late 2026): assistant content is exposed as a
    // search unit. The outermost unit is the best fold target because it contains
    // the assistant heading and the complete rendered answer body.
    const modernUnits = Array.from(
      scope.querySelectorAll(
        '[data-content-search-unit-key$=":assistant"], ' +
        '[data-chatgpt-search-unit-key$=":assistant"]'
      )
    ).filter((node) => !isPresentationCopy(node));

    if (modernUnits.length > 0) {
      return deduplicateTopLevel(modernUnits);
    }

    // Alternate transcript layout: an ordered list of explicit role-tagged turns.
    const transcriptMessages = Array.from(
      scope.querySelectorAll(
        'ol[data-conversation-transcript] > li[data-message-role="assistant"], ' +
        '[data-conversation-transcript] li[data-message-role="assistant"]'
      )
    ).filter((node) => !isPresentationCopy(node));

    if (transcriptMessages.length > 0) {
      return deduplicateTopLevel(transcriptMessages);
    }

    // Transitional/current layouts may expose the assistant body but not the
    // search-unit wrapper. Promote it to the nearest known assistant container.
    const modernBodies = Array.from(
      scope.querySelectorAll(
        '[data-markdown-text-style="assistant-message"], [data-assistant-markdown]'
      )
    ).filter((node) => !isPresentationCopy(node));

    if (modernBodies.length > 0) {
      const promoted = modernBodies.map(
        (node) =>
          node.closest(
            '[data-content-search-unit-key$=":assistant"], ' +
            '[data-chatgpt-search-unit-key$=":assistant"], ' +
            'li[data-message-role="assistant"]'
          ) || node
      );
      return deduplicateTopLevel(promoted);
    }

    // Older current layout: section/article turns and message-author-role nodes.
    const results = [];
    const turnNodes = scope.querySelectorAll(
      'section[data-turn="assistant"], article[data-turn="assistant"], [data-turn="assistant"]'
    );

    turnNodes.forEach((turn) => {
      const innerRole = turn.querySelector('[data-message-author-role="assistant"]');
      results.push(innerRole || turn);
    });

    const directAssistant = scope.querySelectorAll(
      '[data-message-author-role="assistant"]'
    );
    directAssistant.forEach((node) => results.push(node));

    if (results.length > 0) {
      return deduplicateTopLevel(results);
    }

    // Last-resort role heading fallback. Do not use the whole [data-turn-key]
    // wrapper here because it can contain both the user prompt and assistant reply.
    const assistantHeadings = Array.from(
      scope.querySelectorAll('[data-conversation-role="assistant"]')
    );
    if (assistantHeadings.length > 0) {
      const promoted = assistantHeadings
        .map((node) => node.parentElement || node)
        // Never collapse an entire turn wrapper that also contains the prompt.
        .filter(
          (node) =>
            !node.querySelector(
              '[data-user-message-bubble="true"], ' +
              '[data-content-search-unit-key$=":user"], ' +
              '[data-message-role="user"], ' +
              '[data-message-author-role="user"]'
            )
        );
      if (promoted.length > 0) return deduplicateTopLevel(promoted);
    }

    // Fallback for older wrappers without an explicit assistant role marker.
    const genericTurns = scope.querySelectorAll(
      'article[data-testid^="conversation-turn-"], ' +
      'section[data-testid^="conversation-turn-"], ' +
      '[data-testid^="conversation-turn-"]'
    );
    genericTurns.forEach((turn) => {
      const isUser =
        turn.getAttribute("data-turn") === "user" ||
        Boolean(turn.querySelector('[data-message-author-role="user"]'));
      if (isUser) return;

      const hasAssistantContent = Boolean(
        turn.querySelector(".markdown, .prose, [class*='markdown'], pre, p")
      );
      if (hasAssistantContent) results.push(turn);
    });

    return deduplicateTopLevel(results);
  }

  function getChatGPTNativeId(container) {
    const firstToken = (value) => {
      if (!value) return null;
      const token = String(value).trim().split(/[\s,]+/)[0];
      return token || null;
    };

    const directAttributes = [
      "data-chatgpt-selection-message-id",
      "data-message-id",
      "data-chatgpt-search-message-ids",
      "data-content-search-message-ids"
    ];
    for (const attribute of directAttributes) {
      const value = firstToken(container.getAttribute(attribute));
      if (value) return value;
    }

    // The alternative transcript layout uses the assistant <li>'s own id.
    if (
      container.matches('li[data-message-role="assistant"]') &&
      container.id
    ) {
      return container.id;
    }

    const descendant = container.querySelector(
      '[data-chatgpt-selection-message-id], [data-message-id], ' +
      '[data-chatgpt-search-message-ids], [data-content-search-message-ids]'
    );
    if (descendant) {
      for (const attribute of directAttributes) {
        const value = firstToken(descendant.getAttribute(attribute));
        if (value) return value;
      }
    }

    const ancestorWithMessageId = container.closest(
      '[data-chatgpt-selection-message-id], [data-message-id]'
    );
    if (ancestorWithMessageId) {
      for (const attribute of directAttributes.slice(0, 2)) {
        const value = firstToken(ancestorWithMessageId.getAttribute(attribute));
        if (value) return value;
      }
    }

    // Use the per-unit key only when no real message ID is exposed.
    const directUnitKey =
      container.getAttribute("data-content-search-unit-key") ||
      container.getAttribute("data-chatgpt-search-unit-key");
    if (directUnitKey) return directUnitKey;

    const ancestorUnit = container.parentElement && container.parentElement.closest(
      '[data-content-search-unit-key], [data-chatgpt-search-unit-key]'
    );
    if (ancestorUnit) {
      const unitKey =
        ancestorUnit.getAttribute("data-content-search-unit-key") ||
        ancestorUnit.getAttribute("data-chatgpt-search-unit-key");
      if (unitKey) return unitKey;
    }

    const turn = container.closest("[data-turn-id], [data-turn-key]");
    if (turn) {
      return (
        turn.getAttribute("data-turn-id") ||
        turn.getAttribute("data-turn-key") ||
        null
      );
    }

    return null;
  }

  function getChatGPTChatKey(loc) {
    const path = loc.pathname || "/";
    // Matches /c/<uuid>, /g/<gpt>/c/<uuid>, /share/<uuid>
    const match = path.match(/\/(?:c|share)\/([a-zA-Z0-9_-]+)/);
    if (match) return `chatgpt.com:/c/${match[1]}`;
    // Ephemeral new-chat URL (no permanent ID yet)
    return null;
  }

  const ADAPTERS = [
    {
      id: "chatgpt",
      name: "ChatGPT",
      hosts: ["chatgpt.com", "www.chatgpt.com", "chat.openai.com"],
      messageSelector:
        '[data-content-search-unit-key$=":assistant"], [data-chatgpt-search-unit-key$=":assistant"], ol[data-conversation-transcript] > li[data-message-role="assistant"], [data-markdown-text-style="assistant-message"], section[data-turn="assistant"], article[data-turn="assistant"], [data-message-author-role="assistant"]',
      findMessages: findChatGPTMessages,
      getNativeId: getChatGPTNativeId,
      getChatKey: getChatGPTChatKey
    },
    {
      id: "claude",
      name: "Claude",
      hosts: ["claude.ai", "www.claude.ai"],
      messageSelector:
        '.font-claude-response, .font-claude-message, [data-testid="assistant-message"], [data-is-streaming]',
      findMessages(root) {
        const found = root.querySelectorAll(this.messageSelector);
        return deduplicateTopLevel(Array.from(found));
      },
      getNativeId(container) {
        return (
          container.getAttribute("data-message-id") || null
        );
      },
      getChatKey(loc) {
        const match = (loc.pathname || "").match(/\/chat\/([a-zA-Z0-9_-]+)/);
        return match ? `claude.ai:/chat/${match[1]}` : null;
      }
    },
    {
      id: "gemini",
      name: "Gemini",
      hosts: ["gemini.google.com"],
      messageSelector: "model-response, .response-container-content",
      findMessages(root) {
        let found = Array.from(root.querySelectorAll("model-response"));
        if (found.length === 0) {
          found = Array.from(root.querySelectorAll(".response-container-content"));
        }
        return deduplicateTopLevel(found);
      },
      getNativeId(container) {
        const id = container.getAttribute("id");
        return id && !id.startsWith("acs-") ? id : null;
      },
      getChatKey(loc) {
        const path = loc.pathname || "";
        const appMatch = path.match(/\/app\/([a-zA-Z0-9_-]+)/);
        if (appMatch) return `gemini.google.com:/app/${appMatch[1]}`;
        const gemMatch = path.match(/\/gem\/[^/]+\/([a-zA-Z0-9_-]+)/);
        if (gemMatch) return `gemini.google.com:/gem/${gemMatch[1]}`;
        return null;
      }
    },
    {
      id: "deepseek",
      name: "DeepSeek",
      hosts: ["chat.deepseek.com"],
      messageSelector: ".ds-markdown",
      findMessages(root) {
        return deduplicateTopLevel(Array.from(root.querySelectorAll(this.messageSelector)));
      },
      getNativeId() {
        return null;
      },
      getChatKey(loc) {
        const match = (loc.pathname || "").match(/\/a\/chat\/s\/([a-zA-Z0-9_-]+)/);
        return match ? `chat.deepseek.com:/s/${match[1]}` : null;
      }
    },
    {
      id: "perplexity",
      name: "Perplexity",
      hosts: ["www.perplexity.ai", "perplexity.ai"],
      messageSelector: ".prose",
      findMessages(root) {
        return deduplicateTopLevel(Array.from(root.querySelectorAll(this.messageSelector)));
      },
      getNativeId() {
        return null;
      },
      getChatKey(loc) {
        const match = (loc.pathname || "").match(/\/search\/([a-zA-Z0-9_.-]+)/);
        return match ? `perplexity.ai:/search/${match[1]}` : null;
      }
    },

  ];

  function getActiveAdapter() {
    const hostname = (window.location.hostname || "").toLowerCase();
    for (const adapter of ADAPTERS) {
      if (adapter.hosts.includes(hostname)) {
        return adapter;
      }
    }
    return null;
  }

  window.AIShrinkerAdapters = {
    ADAPTERS,
    getActiveAdapter,
    deduplicateTopLevel
  };
})();
