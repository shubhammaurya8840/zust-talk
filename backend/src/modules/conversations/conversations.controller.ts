import { Request, Response } from "express";
import { ConversationType, MemberRole } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { HttpError } from "../../utils/http-error";
import { isUserOnline, io } from "../../sockets/socket";

const userPublicSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  bio: true,
  primaryLanguage: true,
  socialLinks: true,
  phone: true,
  email: true,
  e2eePublicKey: true,
  e2eeKeyVersion: true,
  lastSeenAt: true,
  createdAt: true,
};

function enrichMembers(conv: any, viewerId?: string) {
  if (!conv) return conv;
  return {
    ...conv,
    members: (conv.members || []).map((m: any) => ({
      ...m,
      encryptedGroupKey: viewerId && m.userId !== viewerId ? undefined : m.encryptedGroupKey,
      user: m.user ? { ...m.user, isOnline: isUserOnline(m.user.id) } : m.user,
    })),
  };
}

async function assertMember(conversationId: string, userId: string) {
  const member = await prisma.conversationMember.findUnique({ where: { conversationId_userId: { conversationId, userId } } });
  if (!member) throw new HttpError(403, "You are not a member of this conversation");
  return member;
}

export async function list(req: Request, res: Response) {
  const rows = await prisma.conversation.findMany({
    where: { members: { some: { userId: req.auth!.userId } } },
    include: {
      members: { include: { user: { select: userPublicSelect } } },
      messages: { orderBy: { createdAt: "desc" }, take: 1, include: { receipts: true, attachments: true } }
    },
    orderBy: { updatedAt: "desc" }
  });
  res.json({ success: true, conversations: rows.map((r) => enrichMembers(r, req.auth!.userId)) });
}

export async function getById(req: Request, res: Response) {
  const conversationId = req.params.conversationId as string;
  await assertMember(conversationId, req.auth!.userId);
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: {
      members: { include: { user: { select: userPublicSelect } } },
      messages: { orderBy: { createdAt: "desc" }, take: 1, include: { receipts: true, attachments: true } }
    }
  });
  if (!conversation) throw new HttpError(404, "Conversation not found");
  res.json({ success: true, conversation: enrichMembers(conversation, req.auth!.userId) });
}

export async function toggleArchive(req: Request, res: Response) {
  const conversationId = req.params.conversationId as string;
  await assertMember(conversationId, req.auth!.userId);
  const archived = Boolean(req.body?.archived);
  const updated = await prisma.conversationMember.update({
    where: { conversationId_userId: { conversationId, userId: req.auth!.userId } },
    data: { archivedAt: archived ? new Date() : null },
  });
  res.json({ success: true, archived: Boolean(updated.archivedAt), archivedAt: updated.archivedAt });
}

export async function createDirect(req: Request, res: Response) {
  const userId = req.auth!.userId;
  const otherId = req.body.userId as string;
  if (userId === otherId) throw new HttpError(400, "Cannot create a conversation with yourself");
  const other = await prisma.user.findUnique({ where: { id: otherId } });
  if (!other || !other.isActive) throw new HttpError(404, "User not found");
  const blocked = await prisma.userBlock.findFirst({ where: { OR: [{ blockerId: userId, blockedId: otherId }, { blockerId: otherId, blockedId: userId }] } });
  if (blocked) throw new HttpError(403, "Conversation cannot be created because a user has blocked the other");
  const existing = await prisma.conversation.findFirst({
    where: { type: ConversationType.DIRECT, AND: [{ members: { some: { userId } } }, { members: { some: { userId: otherId } } }] },
    include: { members: { include: { user: { select: userPublicSelect } } } }
  });
  if (existing) return res.json({ success: true, conversation: enrichMembers(existing, userId), existing: true });
  const conversation = await prisma.conversation.create({
    data: { type: ConversationType.DIRECT, members: { create: [{ userId, role: MemberRole.OWNER }, { userId: otherId }] } },
    include: { members: { include: { user: { select: userPublicSelect } } } }
  });
  res.status(201).json({ success: true, conversation: enrichMembers(conversation, userId) });
}

export async function createGroup(req: Request, res: Response) {
  const ids = [...new Set([req.auth!.userId, ...(req.body.memberIds as string[])])];
  const found = await prisma.user.count({ where: { id: { in: ids }, isActive: true } });
  if (found !== ids.length) throw new HttpError(400, "One or more members do not exist or are inactive");
  const conversation = await prisma.conversation.create({
    data: { type: ConversationType.GROUP, title: req.body.title, members: { create: ids.map(id => ({ userId: id, role: id === req.auth!.userId ? MemberRole.OWNER : MemberRole.MEMBER })) } },
    include: { members: { include: { user: { select: userPublicSelect } } } }
  });
  res.status(201).json({ success: true, conversation: enrichMembers(conversation, req.auth!.userId) });
}

export async function updateGroup(req: Request, res: Response) {
  const conversationId = req.params.conversationId as string;
  const currentMember = await assertMember(conversationId, req.auth!.userId);
  if (currentMember.role === MemberRole.MEMBER) throw new HttpError(403, "Only admins or owners can update group details");
  const updated = await prisma.conversation.update({
    where: { id: conversationId },
    data: { title: req.body.title }
  });
  res.json({ success: true, conversation: updated });
}

export async function members(req: Request, res: Response) {
  const conversationId = req.params.conversationId as string;
  await assertMember(conversationId, req.auth!.userId);
  const rows = await prisma.conversationMember.findMany({
    where: { conversationId },
    include: { user: { select: userPublicSelect } }
  });
  res.json({
    success: true,
    members: rows.map((m) => ({
      ...m,
      user: m.user ? { ...m.user, isOnline: isUserOnline(m.user.id) } : m.user,
    })),
  });
}

export async function addMember(req: Request, res: Response) {
  const conversationId = req.params.conversationId as string;
  const currentMember = await assertMember(conversationId, req.auth!.userId);
  const conversation = await prisma.conversation.findUnique({ where: { id: conversationId } });
  if (!conversation || conversation.type !== ConversationType.GROUP) throw new HttpError(400, "Members can only be added to group conversations");
  if (currentMember.role === MemberRole.MEMBER) throw new HttpError(403, "Only admins or owners can add members");

  const targetUserId = req.body.userId as string;
  const targetUser = await prisma.user.findUnique({ where: { id: targetUserId } });
  if (!targetUser || !targetUser.isActive) throw new HttpError(404, "User not found or inactive");

  const alreadyMember = await prisma.conversationMember.findUnique({ where: { conversationId_userId: { conversationId, userId: targetUserId } } });
  if (alreadyMember) throw new HttpError(400, "User is already a member of this conversation");

  const newMember = await prisma.conversationMember.create({
    data: { conversationId, userId: targetUserId, role: MemberRole.MEMBER },
    include: { user: { select: userPublicSelect } }
  });
  res.status(201).json({
    success: true,
    member: {
      ...newMember,
      user: newMember.user ? { ...newMember.user, isOnline: isUserOnline(newMember.user.id) } : newMember.user,
    },
  });
}

export async function removeMember(req: Request, res: Response) {
  const conversationId = req.params.conversationId as string;
  const targetUserId = req.params.userId as string;
  const currentMember = await assertMember(conversationId, req.auth!.userId);
  const conversation = await prisma.conversation.findUnique({ where: { id: conversationId } });
  if (!conversation || conversation.type !== ConversationType.GROUP) throw new HttpError(400, "Members can only be removed from group conversations");

  if (targetUserId !== req.auth!.userId && currentMember.role === MemberRole.MEMBER) {
    throw new HttpError(403, "Only admins or owners can remove other members");
  }

  await prisma.conversationMember.delete({
    where: { conversationId_userId: { conversationId, userId: targetUserId } }
  });

  // Rotate group key version so removed user cannot decrypt future messages
  const rotated = await prisma.conversation.update({
    where: { id: conversationId },
    data: { e2eeKeyVersion: { increment: 1 } },
    select: { e2eeKeyVersion: true },
  });
  await prisma.conversationMember.updateMany({
    where: { conversationId },
    data: { encryptedGroupKey: null, groupKeyVersion: 0 },
  });

  if (io) {
    io.to(`conversation:${conversationId}`).emit("conversation:e2ee-rotate", {
      conversationId,
      e2eeKeyVersion: rotated.e2eeKeyVersion,
    });
  }

  res.json({ success: true, message: "Member removed", e2eeKeyVersion: rotated.e2eeKeyVersion });
}

export async function setGroupKeys(req: Request, res: Response) {
  const conversationId = req.params.conversationId as string;
  const callerId = req.auth!.userId;
  await assertMember(conversationId, callerId);

  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: { members: { select: { userId: true } } },
  });
  if (!conversation || conversation.type !== ConversationType.GROUP) {
    throw new HttpError(400, "Group keys apply only to group conversations");
  }

  const keyVersion = Number(req.body.keyVersion);
  const envelopes = req.body.envelopes as Array<{ userId: string; encryptedGroupKey: string }>;
  const memberSet = new Set(conversation.members.map((m) => m.userId));

  const validEnvelopes = envelopes.filter((e) => memberSet.has(e.userId));
  if (validEnvelopes.length === 0) {
    throw new HttpError(400, "No valid group member key envelopes provided");
  }

  await prisma.$transaction([
    prisma.conversation.update({
      where: { id: conversationId },
      data: { e2eeKeyVersion: keyVersion },
    }),
    ...validEnvelopes.map((env) =>
      prisma.conversationMember.updateMany({
        where: { conversationId, userId: env.userId },
        data: { encryptedGroupKey: env.encryptedGroupKey, groupKeyVersion: keyVersion },
      })
    ),
  ]);

  if (io) {
    for (const env of validEnvelopes) {
      io.to(`user:${env.userId}`).emit("conversation:e2ee-updated", {
        conversationId,
        e2eeKeyVersion: keyVersion,
        encryptedGroupKey: env.encryptedGroupKey,
      });
    }
  }

  res.json({
    success: true,
    conversationId,
    e2eeKeyVersion: keyVersion,
    updatedMembers: validEnvelopes.length,
  });
}

export async function sendSecurityAlert(req: Request, res: Response) {
  const conversationId = req.params.conversationId as string;
  const userId = req.auth!.userId;
  const kind = req.body.kind === "screen_record" ? "screen_record" : "screenshot";

  await assertMember(conversationId, userId);

  const actor = await prisma.user.findUnique({
    where: { id: userId },
    select: { displayName: true, username: true },
  });
  const actorName = actor?.displayName || actor?.username || "Someone";
  const alertBody =
    kind === "screen_record"
      ? `🚨 ${actorName} started screen recording this chat`
      : `📸 ${actorName} took a screenshot of this chat`;

  // Prevent duplicate alerts if Socket.IO & REST fire together within 2s
  const recentDuplicate = await prisma.message.findFirst({
    where: {
      conversationId,
      senderId: userId,
      type: "SYSTEM",
      body: alertBody,
      createdAt: { gt: new Date(Date.now() - 2000) },
    },
    include: {
      sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      receipts: true,
      attachments: true,
    },
    orderBy: { createdAt: "desc" },
  });

  if (recentDuplicate) {
    return res.status(200).json({ success: true, message: recentDuplicate, deduplicated: true });
  }

  const systemMsg = await prisma.message.create({
    data: {
      conversationId,
      senderId: userId,
      body: alertBody,
      type: "SYSTEM",
    },
    include: {
      sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      receipts: true,
      attachments: true,
    },
  });

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { updatedAt: new Date() },
  });

  if (io) {
    const convMembers = await prisma.conversationMember.findMany({
      where: { conversationId },
      select: { userId: true },
    });
    for (const m of convMembers) {
      io.to(`user:${m.userId}`).emit("message:new", systemMsg);
    }
    io.to(`conversation:${conversationId}`).emit("message:new", systemMsg);
  }

  res.status(201).json({ success: true, message: systemMsg });
}
