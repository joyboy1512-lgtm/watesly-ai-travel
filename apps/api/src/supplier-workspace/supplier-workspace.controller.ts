import { Body, Controller, ForbiddenException, Get, NotFoundException, Param, Post } from "@nestjs/common";
import { CurrentUser, RequirePermissions } from "../auth/decorators";
import type { AuthUser } from "../auth/auth.types";
import { AuditService } from "../common/audit.service";
import { PrismaService } from "../prisma/prisma.service";
import { BotPipelineService } from "../pipeline/bot-pipeline.service";
import { deniedStatus, SupplierWorkspaceService } from "./supplier-workspace.service";

@Controller("supplier-workspace")
@RequirePermissions("providers.manage")
export class SupplierWorkspaceController {
  constructor(
    private readonly desk: SupplierWorkspaceService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly pipeline: BotPipelineService,
  ) {}

  @Get("capabilities")
  capabilities() {
    return this.desk.capabilities();
  }

  @Get("accounts")
  accounts(@CurrentUser() user: AuthUser) {
    return this.desk.list(user.organizationId);
  }

  @Post("accounts/:id/input")
  async input(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body() body: { type?: string; x?: number; y?: number; deltaX?: number; deltaY?: number; text?: string; key?: string; shot?: boolean; steps?: Array<{ type?: string; x?: number; y?: number }> },
  ) {
    try {
      const frame = await this.desk.input(user.organizationId, id, user.userId, body);
      await this.audit.log({
        organizationId: user.organizationId,
        actorUserId: user.userId,
        action: "supplier.browser.input",
        entityType: "SupplierBrowserAccount",
        entityId: id,
        after: { type: Array.isArray(body.steps) ? "drag" : body.type === "text" ? "text" : body.type || "click" },
      });
      return frame;
    } catch (err) {
      throw this.asHttp(err);
    }
  }

  @Get("accounts/:id/frame")
  async frame(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    try {
      return await this.desk.frame(user.organizationId, id);
    } catch (err) {
      throw this.asHttp(err);
    }
  }

  @Post("accounts")
  async create(
    @CurrentUser() user: AuthUser,
    @Body() body: { name?: string; loginUrl?: string; kind?: "hotel" | "flight"; idleMinutes?: number },
  ) {
    try {
      const account = await this.desk.create(user.organizationId, {
        name: body.name || "",
        loginUrl: body.loginUrl || "",
        kind: body.kind === "flight" ? "flight" : "hotel",
        idleMinutes: body.idleMinutes,
      });
      await this.audit.log({
        organizationId: user.organizationId,
        actorUserId: user.userId,
        action: "supplier.account.create",
        entityType: "SupplierBrowserAccount",
        entityId: account.id,
        after: { name: account.name, kind: account.kind, profileKey: account.profileKey },
      });
      return account;
    } catch (err) {
      throw this.asHttp(err);
    }
  }

  @Post("run")
  async run(
    @CurrentUser() user: AuthUser,
    @Body() body: { operation?: string; accountId?: string; query?: Record<string, string>; conversationId?: string; inquiryId?: string },
  ) {
    try {
      const result = await this.desk.operate(user.organizationId, body.operation || "", {
        accountId: body.accountId,
        holder: user.userId,
        query: body.query,
        conversationId: body.conversationId,
        inquiryId: body.inquiryId,
      });
      if (body.operation === "request_staff" && body.conversationId && result && typeof result === "object" && "payload" in result) {
        const payload = (result as { payload: { reason: string; contextSummary: string } }).payload;
        return { ...result, handoff: await this.handoff(user, body.conversationId, body.inquiryId, payload) };
      }
      return result;
    } catch (err) {
      throw this.asHttp(err);
    }
  }

  @Post("accounts/:id/idle")
  async idle(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: { minutes?: number }) {
    try {
      return await this.desk.setIdle(user.organizationId, id, Number(body.minutes));
    } catch (err) {
      throw this.asHttp(err);
    }
  }

  private async handoff(
    user: AuthUser,
    conversationId: string,
    inquiryId: string | undefined,
    payload: { reason: string; contextSummary: string },
  ) {
    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, organizationId: user.organizationId },
      include: { contact: true },
    });
    if (!conversation) throw new NotFoundException("Conversation was not found for this company.");
    const handoff = await this.prisma.handoff.create({
      data: {
        organizationId: user.organizationId,
        conversationId,
        inquiryId: inquiryId || null,
        reason: payload.reason,
        status: "open",
        contextSummary: payload.contextSummary,
      },
    });
    await this.prisma.conversation.update({
      where: { id: conversationId },
      data: { assigneeType: "human", assignedUserId: user.userId, status: "pending" },
    });
    const members = await this.prisma.membership.findMany({
      where: { organizationId: user.organizationId, status: "active", role: { code: { in: ["owner", "admin", "agent"] } } },
    });
    if (members.length) {
      await this.prisma.notification.createMany({
        data: members.map((member) => ({
          organizationId: user.organizationId,
          userId: member.userId,
          type: "handoff",
          title: "تحويل نتيجة مورد إلى موظف",
          body: payload.reason,
          linkRef: `/dashboard/conversations?id=${conversationId}`,
        })),
      });
    }
    const body = "استلمنا طلب الحجز. حوّلناه إلى موظف مع نتيجة البحث، ولن تُصدر التذكرة من هنا.";
    if (conversation.contact.waId.startsWith("fixture-test-")) {
      await this.prisma.message.create({
        data: {
          organizationId: user.organizationId,
          conversationId,
          direction: "outbound",
          channel: "internal",
          type: "text",
          body,
          status: "stored",
          sentByUserId: user.userId,
        },
      });
    } else {
      try {
        await this.pipeline.replyToConversation({
          organizationId: user.organizationId,
          conversationId,
          body,
          sentByUserId: user.userId,
        });
      } catch {
        // The handoff remains even when WhatsApp is outside its window.
      }
    }
    await this.audit.log({
      organizationId: user.organizationId,
      actorUserId: user.userId,
      action: "supplier.handoff",
      entityType: "Handoff",
      entityId: handoff.id,
      after: { conversationId, source: "supplier-workspace" },
    });
    return handoff;
  }

  private asHttp(err: unknown): Error {
    const denied = deniedStatus(err);
    if (!denied) return err instanceof Error ? err : new ForbiddenException("Supplier request failed.");
    if (denied.code === "not_found") return new NotFoundException(denied.message);
    return new ForbiddenException({ code: denied.code, message: denied.message });
  }
}
