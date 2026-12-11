import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { EmailService } from '../../email/email.service';
import { AdminMessagingService } from '../services/admin-messaging.service';
import { AdminAuditService } from '../services/admin-audit.service';
import { JwtAuthGuard } from '../../auth/guards';
import { PoliciesGuard } from '../../casl/guards/policies.guard';
import { AdminMessagingController } from './admin-messaging.controller';

describe('AdminMessagingController compose integration', () => {
  let app: INestApplication;
  let mailer: { sendMail: jest.Mock };

  beforeAll(async () => {
    mailer = { sendMail: jest.fn().mockResolvedValue({}) };
    const emailService = new EmailService(mailer as any, {} as any);
    const templatesRepository = {
      create: jest.fn((value) => value),
      save: jest.fn().mockImplementation(async (value) => ({
        id: 'template-id',
        ...value,
      })),
    };
    const messagesRepository = {
      create: jest.fn((value) => value),
      save: jest.fn().mockImplementation(async (value) => ({
        id: 'message-id',
        ...value,
      })),
    };
    const usersRepository = {
      createQueryBuilder: jest.fn(() => {
        const queryBuilder = {
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          getMany: jest
            .fn()
            .mockResolvedValue([{ email: 'recipient@example.com' }]),
        };
        return queryBuilder;
      }),
    };
    const messagingService = new AdminMessagingService(
      messagesRepository as any,
      templatesRepository as any,
      usersRepository as any,
      {} as any,
      emailService,
    );

    const testingModule = Test.createTestingModule({
      controllers: [AdminMessagingController],
      providers: [
        { provide: AdminMessagingService, useValue: messagingService },
        { provide: AdminAuditService, useValue: { log: jest.fn() } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PoliciesGuard)
      .useValue({ canActivate: () => true });
    const moduleRef = await testingModule.compile();

    app = moduleRef.createNestApplication();
    app.use((req: any, _res: any, next: () => void) => {
      req.user = { id: 'admin-id' };
      next();
    });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    mailer.sendMail.mockClear();
  });

  it('renders legacy editor HTML submitted in body and stores a readable fallback', async () => {
    const response = await request(app.getHttpServer())
      .post('/admin/messages/compose')
      .send({
        subject: 'A test mail',
        body: '<p><strong>Confirming </strong><u>that the</u> rich-text editor works<a href="https://example.com">link</a></p><script>alert(1)</script>',
      })
      .expect(201);

    const email = mailer.sendMail.mock.calls[0][0];
    expect(email.html).toContain('<strong>Confirming </strong>');
    expect(email.html).toContain('<u>that the</u>');
    expect(email.html).not.toContain('&lt;p&gt;');
    expect(email.html).not.toContain('<script>');
    expect(email.text).toContain('rich-text editor works');
    expect(email.text).not.toMatch(/<\/?(?:p|strong|u|script)\b/);
    expect(email.text).not.toContain('alert(1)');
    expect(response.body.message.body).toBe(email.text);
    expect(response.body.message.metadata.bodyHtml).toContain('<strong>');
    expect(response.body.template.metadata.bodyHtml).toContain('<strong>');
  });

  it('escapes ordinary text and subject while preserving the plain-text alternative', async () => {
    const body = 'Balance < 100 & savings > 20\n\nContact <user@example.com>';
    await request(app.getHttpServer())
      .post('/admin/messages/compose')
      .send({ subject: '<img src=x onerror=alert(1)>', body })
      .expect(201);

    const email = mailer.sendMail.mock.calls[0][0];
    expect(email.text).toBe(body);
    expect(email.html).toContain('Balance &lt; 100 &amp; savings &gt; 20');
    expect(email.html).toContain('&lt;user@example.com&gt;');
    expect(email.html).not.toContain('<img');
  });

  it('accepts rich HTML and an attachment, sanitizes HTML, and sends the branded email', async () => {
    await request(app.getHttpServer())
      .post('/admin/messages/compose')
      .field('channel', 'email')
      .field('recipientGroup', 'all_users')
      .field('subject', 'A formatted update')
      .field('body', 'Hello! This is the plain text fallback.')
      .field(
        'bodyHtml',
        '<h2>Welcome</h2><p><strong>Formatted content</strong></p><script>alert(1)</script><p onclick="alert(1)">Safe content</p>',
      )
      .attach('attachment', Buffer.from('sample attachment'), {
        filename: 'guide.txt',
        contentType: 'text/plain',
      })
      .expect((response) => {
        if (response.status !== 201) {
          throw new Error(JSON.stringify(response.body));
        }
      });

    expect(mailer.sendMail).toHaveBeenCalledTimes(1);
    const email = mailer.sendMail.mock.calls[0][0];
    expect(email.to).toBe('recipient@example.com');
    expect(email.text).toBe('Hello! This is the plain text fallback.');
    expect(email.html).toContain('<h2>Welcome</h2>');
    expect(email.html).toContain('<strong>Formatted content</strong>');
    expect(email.html).toContain('Safe content');
    expect(email.html).toContain('background:#135ed6;border-bottom:4px solid #cae596');
    expect(email.html).not.toContain('>MyTrackr</div>');
    expect(email.html).not.toContain('<script>');
    expect(email.html).not.toContain('onclick=');
    expect(email.attachments).toEqual([
      expect.objectContaining({
        filename: 'guide.txt',
        contentType: 'text/plain',
      }),
    ]);
  });
});
