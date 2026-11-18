import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { User } from '../../auth/entities/user.entity';
import { Subscription } from '../../payments/entities/subscription.entity';
import { EmailService } from '../../email/email.service';
import {
  normalizeEmailContent,
  sanitizeEmailHtml,
} from '../../email/email-content';
import { AdminMessage } from '../entities/admin-message.entity';
import { AdminMessageTemplate } from '../entities/admin-message-template.entity';
import {
  AdminMessageQueryDto,
  AdminMessageTemplateQueryDto,
  ADMIN_RECIPIENT_GROUPS,
  AdminRecipientGroup,
  ComposeAdminMessageDto,
  CreateAdminMessageTemplateDto,
  SaveAdminMessageDraftDto,
  UpdateAdminMessageDto,
  UpdateAdminMessageTemplateDto,
} from '../dto';

@Injectable()
export class AdminMessagingService {
  constructor(
    @InjectRepository(AdminMessage)
    private readonly messagesRepository: Repository<AdminMessage>,
    @InjectRepository(AdminMessageTemplate)
    private readonly templatesRepository: Repository<AdminMessageTemplate>,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    @InjectRepository(Subscription)
    private readonly subscriptionsRepository: Repository<Subscription>,
    private readonly emailService: EmailService,
  ) {}

  async listMessages(query: AdminMessageQueryDto) {
    const { channel, status, search, page = 1, limit = 20 } = query;
    const qb = this.messagesRepository
      .createQueryBuilder('message')
      .orderBy('message.updatedAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (channel) qb.andWhere('message.channel = :channel', { channel });
    if (status) qb.andWhere('message.status = :status', { status });
    if (search) {
      qb.andWhere(
        '(message.subject ILIKE :search OR message.body ILIKE :search OR CAST(message.recipients AS TEXT) ILIKE :search)',
        { search: `%${search}%` },
      );
    }

    const [messages, total] = await qb.getManyAndCount();
    return {
      messages,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async listRecipientGroups() {
    const labels: Record<AdminRecipientGroup, string> = {
      all_users: 'All users',
      active_users: 'Active users',
      inactive_users: 'Inactive users',
      subscribers: 'All subscribers',
      starter_subscribers: 'Starter subscribers',
      web_subscribers: 'Web subscribers',
      solo_subscribers: 'Solo subscribers',
      duo_subscribers: 'Duo subscribers',
      unlimited_subscribers: 'Unlimited subscribers',
      custom: 'Custom recipients',
    };

    return {
      groups: await Promise.all(
        ADMIN_RECIPIENT_GROUPS.map(async (key) => ({
          key,
          label: labels[key],
          recipientCount:
            key === 'custom'
              ? null
              : await this.buildRecipientQuery(key).getCount(),
        })),
      ),
    };
  }

  async getMessage(id: string) {
    const message = await this.messagesRepository.findOne({ where: { id } });
    if (!message) throw new NotFoundException('Message not found');
    return message;
  }

  async updateMessage(id: string, dto: UpdateAdminMessageDto) {
    const message = await this.getMessage(id);
    Object.assign(message, dto);
    return this.messagesRepository.save(message);
  }

  async deleteMessage(id: string) {
    const message = await this.getMessage(id);
    await this.messagesRepository.remove(message);
    return { message: 'Message deleted successfully', id };
  }

  async bulkMoveToTrash(ids: string[]) {
    const messages = await this.messagesRepository.findBy({ id: In(ids) });
    const trashedAt = new Date();

    messages.forEach((message) => {
      message.status = 'trash';
      message.trashedAt = trashedAt;
    });

    if (messages.length > 0) {
      await this.messagesRepository.save(messages);
    }

    const affectedIds = messages.map((message) => message.id);
    const affectedIdSet = new Set(affectedIds);
    return {
      message: 'Messages moved to trash successfully',
      requested: ids.length,
      affected: affectedIds.length,
      ids: affectedIds,
      notFoundIds: ids.filter((id) => !affectedIdSet.has(id)),
    };
  }

  async bulkDeleteMessages(ids: string[]) {
    const messages = await this.messagesRepository.findBy({ id: In(ids) });

    if (messages.length > 0) {
      await this.messagesRepository.remove(messages);
    }

    const affectedIds = messages.map((message) => message.id);
    const affectedIdSet = new Set(affectedIds);
    return {
      message: 'Messages deleted successfully',
      requested: ids.length,
      affected: affectedIds.length,
      ids: affectedIds,
      notFoundIds: ids.filter((id) => !affectedIdSet.has(id)),
    };
  }

  async composeMessage(
    adminId: string,
    dto: ComposeAdminMessageDto,
    attachment?: Express.Multer.File,
  ) {
    const channel = dto.channel || 'email';
    const subject = dto.subject;
    const content =
      channel === 'email'
        ? normalizeEmailContent(dto.body, dto.bodyHtml)
        : { text: dto.body, html: undefined };
    const body = content.text;
    const bodyHtml = content.html;
    const recipients = await this.resolveRecipients(dto);

    const messageMetadata = {
      ...(dto.metadata || {}),
      ...(bodyHtml ? { bodyHtml } : {}),
      ...(attachment
        ? {
            attachment: {
              filename: attachment.originalname,
              contentType: attachment.mimetype,
              size: attachment.size,
            },
          }
        : {}),
    };
    const templateMetadata = {
      ...(dto.metadata || {}),
      ...(bodyHtml ? { bodyHtml } : {}),
    };

    const savedTemplate =
      dto.saveAsTemplate !== false
        ? await this.createTemplate(adminId, {
            channel,
            name: dto.templateName || subject,
            subject,
            body,
            metadata: templateMetadata,
          })
        : null;

    const message = this.messagesRepository.create({
      channel,
      status: 'sent',
      recipientGroup: dto.recipientGroup || 'all_users',
      recipients,
      subject,
      body,
      metadata: Object.keys(messageMetadata).length ? messageMetadata : null,
      templateId: savedTemplate?.id || null,
      createdBy: adminId,
      sentAt: new Date(),
    });

    const saved = await this.messagesRepository.save(message);

    let sent = 0;
    const failed: Array<{ recipient: string; reason: string }> = [];

    if (channel === 'email') {
      for (const recipient of recipients) {
        try {
          if (attachment) {
            await this.emailService.sendCustomEmail(
              recipient,
              subject,
              body,
              attachment,
              bodyHtml || undefined,
            );
          } else if (bodyHtml) {
            await this.emailService.sendCustomEmail(
              recipient,
              subject,
              body,
              undefined,
              bodyHtml,
            );
          } else {
            await this.emailService.sendCustomEmail(recipient, subject, body);
          }
          sent++;
        } catch (error) {
          failed.push({
            recipient,
            reason: error instanceof Error ? error.message : 'Unknown error',
          });
        }
      }
    } else {
      sent = recipients.length;
      saved.metadata = {
        ...(saved.metadata || {}),
        deliveryNote:
          'Push notification delivery is queued/logged for provider integration.',
      };
      await this.messagesRepository.save(saved);
    }

    if (failed.length > 0) {
      saved.status = sent > 0 ? 'sent' : 'failed';
      saved.metadata = { ...(saved.metadata || {}), failures: failed };
      await this.messagesRepository.save(saved);
    }

    return {
      message: saved,
      template: savedTemplate,
      delivery: {
        totalRecipients: recipients.length,
        sent,
        failed: failed.length,
        failures: failed,
      },
    };
  }

  async saveDraft(adminId: string, dto: SaveAdminMessageDraftDto) {
    const message = this.messagesRepository.create({
      channel: dto.channel || 'email',
      status: 'draft',
      recipientGroup: dto.recipientGroup || 'all_users',
      recipients: dto.recipients || [],
      subject: dto.subject,
      body: dto.body,
      metadata: {
        ...(dto.metadata || {}),
        ...(dto.bodyHtml ? { bodyHtml: sanitizeEmailHtml(dto.bodyHtml) } : {}),
      },
      templateId: null,
      createdBy: adminId,
    });

    return this.messagesRepository.save(message);
  }

  async updateDraft(id: string, dto: SaveAdminMessageDraftDto) {
    const message = await this.messagesRepository.findOne({ where: { id } });
    if (!message) throw new NotFoundException('Message not found');
    if (message.status !== 'draft') {
      throw new NotFoundException('Draft not found');
    }

    Object.assign(message, {
      channel: dto.channel || message.channel,
      recipientGroup: dto.recipientGroup ?? message.recipientGroup,
      recipients: dto.recipients ?? message.recipients,
      subject: dto.subject ?? message.subject,
      body: dto.body ?? message.body,
      metadata: {
        ...(message.metadata || {}),
        ...(dto.metadata || {}),
        ...(dto.bodyHtml ? { bodyHtml: sanitizeEmailHtml(dto.bodyHtml) } : {}),
      },
    });

    return this.messagesRepository.save(message);
  }

  async moveToTrash(id: string) {
    const message = await this.messagesRepository.findOne({ where: { id } });
    if (!message) throw new NotFoundException('Message not found');

    message.status = 'trash';
    message.trashedAt = new Date();
    return this.messagesRepository.save(message);
  }

  async restoreFromTrash(id: string) {
    const message = await this.messagesRepository.findOne({ where: { id } });
    if (!message) throw new NotFoundException('Message not found');

    message.status = message.sentAt ? 'sent' : 'draft';
    message.trashedAt = null;
    return this.messagesRepository.save(message);
  }

  async listTemplates(query: AdminMessageTemplateQueryDto) {
    const { channel, search, page = 1, limit = 20 } = query;
    const qb = this.templatesRepository
      .createQueryBuilder('template')
      .where('template.isActive = true')
      .orderBy('template.updatedAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (channel) qb.andWhere('template.channel = :channel', { channel });
    if (search) {
      qb.andWhere(
        '(template.name ILIKE :search OR template.subject ILIKE :search OR template.body ILIKE :search)',
        { search: `%${search}%` },
      );
    }

    const [templates, total] = await qb.getManyAndCount();
    return {
      templates,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async createTemplate(adminId: string, dto: CreateAdminMessageTemplateDto) {
    const template = this.templatesRepository.create({
      channel: dto.channel || 'email',
      name: dto.name,
      subject: dto.subject,
      body: dto.body,
      metadata: dto.metadata || null,
      createdBy: adminId,
    });

    return this.templatesRepository.save(template);
  }

  async updateTemplate(id: string, dto: UpdateAdminMessageTemplateDto) {
    const template = await this.templatesRepository.findOne({ where: { id } });
    if (!template) throw new NotFoundException('Message template not found');

    Object.assign(template, dto);
    return this.templatesRepository.save(template);
  }

  async deleteTemplate(id: string) {
    const template = await this.templatesRepository.findOne({ where: { id } });
    if (!template) throw new NotFoundException('Message template not found');

    template.isActive = false;
    return this.templatesRepository.save(template);
  }

  private async resolveRecipients(dto: ComposeAdminMessageDto) {
    if (dto.recipients?.length) {
      return Array.from(
        new Set(dto.recipients.map((value) => value.trim())),
      ).filter(Boolean);
    }

    const group = dto.recipientGroup || 'all_users';
    const users = await this.buildRecipientQuery(group).getMany();
    return users
      .map((user) => user.email)
      .filter((email): email is string => Boolean(email));
  }

  private buildRecipientQuery(group: AdminRecipientGroup) {
    const userQb = this.usersRepository
      .createQueryBuilder('recipient_user')
      .where('recipient_user.email IS NOT NULL')
      .andWhere(
        `(recipient_user."securitySettings" IS NULL OR NOT (recipient_user."securitySettings" ? 'deletedAt'))`,
      );

    if (group === 'active_users') {
      userQb.andWhere('recipient_user.isActive = true');
    } else if (group === 'inactive_users') {
      userQb.andWhere('recipient_user.isActive = false');
    } else if (group === 'subscribers' || group.endsWith('_subscribers')) {
      const planSlug =
        group === 'subscribers' ? null : group.slice(0, -'_subscribers'.length);
      userQb.andWhere((qb) => {
        const subQuery = qb
          .subQuery()
          .select('sub."userId"')
          .from(Subscription, 'sub')
          .innerJoin('sub.plan', 'plan')
          .where('sub.status = :activeStatus')
          .andWhere(
            '(sub."currentPeriodEnd" IS NULL OR sub."currentPeriodEnd" >= :now)',
          );
        if (planSlug) {
          subQuery.andWhere('plan.slug = :recipientPlanSlug');
        }
        return `recipient_user.id IN ${subQuery.getQuery()}`;
      });
      userQb.setParameters({
        activeStatus: 'active',
        now: new Date(),
        ...(planSlug ? { recipientPlanSlug: planSlug } : {}),
      });
    }

    return userQb;
  }
}
