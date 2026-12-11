import { FieldValue } from "firebase-admin/firestore";
import { getDb } from "../config/firebase.js";
export async function getLineProfile(lineUserId) {
  const response = await fetch(
    `https://api.line.me/v2/bot/profile/${lineUserId}`,
    {
      headers: {
        Authorization: `Bearer ${process.env.LINE_CHANNEL_ACCESS_TOKEN}`,
      },
    },
  );

  if (!response.ok) {
    throw new Error(`LINE Profile API error: ${response.status}`);
  }

  const profile = await response.json();

  return {
    lineUsername: profile.displayName || null,
    pictureUrl: profile.pictureUrl || null,
  };
}

export async function saveLineProfileIfMissing(lineUserId) {
  const db = getDb();
  const conversationRef = db.collection("conversations").doc(lineUserId);

  const conversationSnap = await conversationRef.get();

  if (conversationSnap.exists && conversationSnap.data().lineUsername) {
    return;
  }

  try {
    const profile = await getLineProfile(lineUserId);

    await conversationRef.set(
      {
        lineUserId,
        lineUsername: profile.lineUsername,
        pictureUrl: profile.pictureUrl,
        lineProfileFetchedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
  } catch (error) {
    // Profile API ล้มเหลวต้องไม่ทำให้การรับข้อความจากลูกค้าล้มเหลว
    console.error("Cannot fetch LINE profile:", error.message);
  }
}
