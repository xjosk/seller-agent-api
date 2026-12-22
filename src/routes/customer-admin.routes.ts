import express, { Router } from 'express';
import { customerIdSchema, customerListQuerySchema, customerNameSchema } from '../models/customer-admin.model.js';
import type { AdminAuthService } from '../services/auth/admin-auth.service.js';
import type { PostgresCustomerAdminRepository } from '../services/customers/postgres-customer-admin-repository.js';

export function createCustomerAdminRouter(
  customers: Pick<PostgresCustomerAdminRepository, 'list' | 'findById' | 'updateName' | 'archive'>,
  authentication: AdminAuthService,
): Router {
  const router = Router();
  router.use(async (request, response, next) => {
    const result = await authentication.authenticate(request.headers);
    if (result.status === 'unauthenticated') {
      response.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (result.status === 'forbidden') {
      response.status(403).json({ error: 'Forbidden' });
      return;
    }
    next();
  });

  router.get('/', async (request, response) => {
    const query = customerListQuerySchema.safeParse(request.query);
    if (!query.success) {
      response.status(400).json({ error: 'Invalid customer query' });
      return;
    }
    response.json(await customers.list(query.data));
  });

  router.use('/:id', (request, response, next) => {
    const id = customerIdSchema.safeParse(request.params['id']);
    if (!id.success) {
      response.status(400).json({ error: 'Invalid customer ID' });
      return;
    }
    next();
  });

  router.get('/:id', async (request, response) => {
    const customer = await customers.findById(request.params['id']);
    if (!customer) {
      response.status(404).json({ error: 'Customer not found' });
      return;
    }
    response.json(customer);
  });

  router.patch('/:id/name', express.json({ limit: '64kb', strict: true }), async (request, response) => {
    const body = customerNameSchema.safeParse(request.body as unknown);
    if (!body.success) {
      response.status(400).json({ error: 'Invalid customer name' });
      return;
    }
    const customer = await customers.updateName(request.params['id'], body.data.name);
    if (!customer) {
      response.status(404).json({ error: 'Customer not found' });
      return;
    }
    response.json(customer);
  });

  router.delete('/:id', async (request, response) => {
    if (!await customers.archive(request.params['id'])) {
      response.status(404).json({ error: 'Customer not found' });
      return;
    }
    response.status(204).end();
  });
  return router;
}
