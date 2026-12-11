export async function replyMessage(replyToken, message) {
  const response = await fetch("https://api.line.me/v2/bot/message/reply", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.LINE_CHANNEL_ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      replyToken,
      messages: [
        {
          type: "text",
          text: message.substring(0, 5000),
        },
      ],
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`LINE API Error: ${error}`);
  }

  return true;
}

export async function showLoadingAnimation(userId, seconds = 20) {
  const response = await fetch(
    "https://api.line.me/v2/bot/chat/loading/start",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.LINE_CHANNEL_ACCESS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        chatId: userId,
        loadingSeconds: seconds,
      }),
    },
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`LINE Loading Error: ${error}`);
  }

  return true;
}

/**
 * Send a push message to a LINE group or user.
 */
export async function pushMessage(targetId, message) {
  if (!process.env.LINE_CHANNEL_ACCESS_TOKEN) {
    throw new Error("LINE_CHANNEL_ACCESS_TOKEN is missing");
  }

  if (!targetId || !message) {
    throw new Error("LINE push target and message are required");
  }

  const response = await fetch("https://api.line.me/v2/bot/message/push", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.LINE_CHANNEL_ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      to: targetId,
      messages: [
        {
          type: "text",
          text: message.substring(0, 5000),
        },
      ],
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`LINE Push Message Error: ${error}`);
  }

  return true;
}
