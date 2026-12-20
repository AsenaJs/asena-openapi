import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { ASENA_CONTEXT_ADAPTER, ASENA_CONTEXT_CONTRACT, defineRequestSchemas } from '@asenajs/asena/adapter';
import { loadArchProject, type ArchRule } from '@asenajs/asena/arch';
import { Controller, Middleware, Service } from '@asenajs/asena/decorators';
import { Get, Post, Put } from '@asenajs/asena/decorators/http';
import { Hidden } from '../../lib/decorators';
import {
  documentedRoutesDeclareInput,
  hiddenOnlyOnControllers,
  hiddenOnlyOnRouteHandlers,
  openApiRules,
} from '../../lib/arch';

type Class = new (...args: any[]) => any;
type RuleFactory = typeof hiddenOnlyOnControllers;

function context(schemas: Parameters<typeof defineRequestSchemas>[0]) {
  class ContractContext {
    static readonly [ASENA_CONTEXT_CONTRACT] = defineRequestSchemas(schemas);
    static readonly [ASENA_CONTEXT_ADAPTER] = 'ergenecore';
  }

  return ContractContext;
}

const violationsOf = async (factory: RuleFactory, components: Class[]) => {
  const app = await loadArchProject({ components });

  return factory(app)
    .check()
    .map(({ subject, message }) => ({ subject, message }));
};

const checkAll = (rules: ArchRule[]) => rules.flatMap((rule) => rule.check());

@Service()
class UserService {
  public find(): string {
    return 'user';
  }
}

@Controller('/users')
class UserController {
  @Get('/:id')
  public get(): string {
    return 'user';
  }
}

describe('hiddenOnlyOnControllers', () => {
  test('a class-level @Hidden() on a service is reported, because it hides nothing there', async () => {
    @Hidden()
    @Service()
    class AuditService {}

    expect(await violationsOf(hiddenOnlyOnControllers, [AuditService, UserController])).toEqual([
      {
        subject: 'AuditService',
        message:
          'AuditService is a service, not a @Controller, so its class-level @Hidden() hides nothing; remove the mark',
      },
    ]);
  });

  test('a class-level @Hidden() on a controller is what the decorator is for', async () => {
    @Hidden()
    @Controller('/internal')
    class InternalController {
      @Get('/metrics')
      public metrics(): string {
        return 'ok';
      }
    }

    expect(await violationsOf(hiddenOnlyOnControllers, [InternalController, UserService])).toEqual([]);
  });

  test('an application that never uses @Hidden() passes', async () => {
    expect(await violationsOf(hiddenOnlyOnControllers, [UserController, UserService])).toEqual([]);
  });
});

describe('hiddenOnlyOnRouteHandlers', () => {
  test('@Hidden() on a controller helper is reported, because the route it meant to hide is still published', async () => {
    @Controller('/accounts')
    class AccountController {
      @Get('/')
      public list(): string {
        return this.format();
      }

      @Hidden()
      public format(): string {
        return 'accounts';
      }
    }

    expect(await violationsOf(hiddenOnlyOnRouteHandlers, [AccountController])).toEqual([
      {
        subject: 'AccountController.format',
        message:
          'AccountController.format is marked @Hidden() but handles no route, so the mark hides nothing; ' +
          'move it to the route method you meant to hide or remove it',
      },
    ]);
  });

  test('@Hidden() on a service method is reported, because only controller routes reach the document', async () => {
    @Service()
    class AuditService {
      @Hidden()
      public record(): void {}
    }

    expect(await violationsOf(hiddenOnlyOnRouteHandlers, [AuditService, UserController])).toEqual([
      {
        subject: 'AuditService.record',
        message:
          'AuditService.record is marked @Hidden(), but AuditService is a service, not a @Controller, ' +
          'so the mark hides nothing; remove it',
      },
    ]);
  });

  test('@Hidden() on a route handler, declared here or on a base controller, passes', async () => {
    abstract class HealthRoutes {
      @Hidden()
      @Get('/health')
      public health(): string {
        return 'ok';
      }
    }

    @Controller('/api')
    class ApiController extends HealthRoutes {
      @Hidden()
      @Get('/debug')
      public debug(): string {
        return 'debug';
      }
    }

    expect(await violationsOf(hiddenOnlyOnRouteHandlers, [ApiController, UserService])).toEqual([]);
  });

  test('an application that never uses @Hidden() passes', async () => {
    expect(await violationsOf(hiddenOnlyOnRouteHandlers, [UserController, UserService])).toEqual([]);
  });
});

describe('documentedRoutesDeclareInput', () => {
  test('a published POST route with neither contract nor validator is reported, because the document shows no input', async () => {
    @Controller('/orders')
    class OrderController {
      @Post('/')
      public create(): string {
        return 'created';
      }
    }

    expect(await violationsOf(documentedRoutesDeclareInput, [OrderController])).toEqual([
      {
        subject: 'POST /orders/ (OrderController.create)',
        message:
          'OrderController.create is published in the OpenAPI document without a request schema; ' +
          'declare its input with a Context.define() contract or a validator, or mark it @Hidden()',
      },
    ]);
  });

  test('a body route with a validator or a contract is documented from it and passes', async () => {
    @Middleware({ validator: true })
    class CreateOrderValidator {
      public json() {
        return z.object({ item: z.string() });
      }
    }

    class UpdateOrderContext extends context({ body: z.object({ item: z.string() }) }) {}

    @Controller('/orders')
    class OrderController {
      @Post({ path: '/', validator: CreateOrderValidator })
      public create(): string {
        return 'created';
      }

      @Put('/:id')
      public update(_context: UpdateOrderContext): string {
        return 'updated';
      }
    }

    expect(await violationsOf(documentedRoutesDeclareInput, [OrderController, CreateOrderValidator])).toEqual([]);
  });

  test('routes that never reach the document are skipped: @Hidden() methods, @Hidden() controllers and GET routes', async () => {
    @Controller('/session')
    class SessionController {
      @Hidden()
      @Post('/logout')
      public logout(): string {
        return 'bye';
      }

      @Get('/')
      public current(): string {
        return 'me';
      }
    }

    @Hidden()
    @Controller('/internal')
    class InternalController {
      @Post('/reindex')
      public reindex(): string {
        return 'ok';
      }
    }

    expect(await violationsOf(documentedRoutesDeclareInput, [SessionController, InternalController])).toEqual([]);
  });

  test('a controller extending a hidden controller is published, so its body routes are checked', async () => {
    @Hidden()
    @Controller('/v1/jobs')
    class JobControllerV1 {
      @Post('/')
      public enqueue(): string {
        return 'queued';
      }
    }

    @Controller('/v2/jobs')
    class JobControllerV2 extends JobControllerV1 {}

    expect(
      (await violationsOf(documentedRoutesDeclareInput, [JobControllerV1, JobControllerV2])).map((v) => v.subject),
    ).toEqual(['POST /v2/jobs/ (JobControllerV2.enqueue)']);
  });

  test('an application with no body routes passes', async () => {
    expect(await violationsOf(documentedRoutesDeclareInput, [UserController, UserService])).toEqual([]);
  });
});

describe('openApiRules.recommended', () => {
  test('a well-formed application that hides an internal controller and a route has no violation', async () => {
    @Hidden()
    @Controller('/internal')
    class InternalController {
      @Get('/metrics')
      public metrics(): string {
        return 'ok';
      }
    }

    @Controller('/session')
    class SessionController {
      @Hidden()
      @Get('/debug')
      public debug(): string {
        return 'debug';
      }

      @Post('/logout')
      public logout(): string {
        return 'bye';
      }
    }

    const app = await loadArchProject({
      components: [InternalController, SessionController, UserController, UserService],
    });

    expect(checkAll(openApiRules.recommended(app))).toEqual([]);
  });

  test('ships only the exact rules: a body route without input is a correct route and is left to the opt-in rule', async () => {
    @Controller('/session')
    class SessionController {
      @Post('/logout')
      public logout(): string {
        return 'bye';
      }
    }

    const app = await loadArchProject({ components: [SessionController] });

    expect(checkAll(openApiRules.recommended(app))).toEqual([]);
    expect(documentedRoutesDeclareInput(app).check()).toHaveLength(1);
  });

  test('an application that does not use OpenAPI at all passes every rule', async () => {
    const app = await loadArchProject({ components: [UserService] });

    expect(checkAll([...openApiRules.recommended(app), documentedRoutesDeclareInput(app)])).toEqual([]);
  });
});
