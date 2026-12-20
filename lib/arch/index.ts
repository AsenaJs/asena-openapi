/**
 * Architecture rules for applications using `@asenajs/asena-openapi`, to be evaluated with
 * `@asenajs/asena/arch`. Requires `@asenajs/asena` >= 0.13.2.
 *
 * @example
 * ```typescript
 * import { loadArchProject, presets } from '@asenajs/asena/arch';
 * import { openApiRules } from '@asenajs/asena-openapi/arch';
 *
 * const app = await loadArchProject();
 * app.verify([...presets.recommended(app), ...openApiRules.recommended(app)]);
 * ```
 *
 * @packageDocumentation
 */
import type { ArchComponent, ArchMethod, ArchProject, ArchRoute, ArchRule } from '@asenajs/asena/arch';
import { getChainedTypedMetadataList, getOwnTypedMetadata } from '@asenajs/asena/utils';
import { OpenApiConstants } from '../constants/OpenApiConstants';

const isHiddenClass = (component: ArchComponent): boolean =>
  getOwnTypedMetadata<boolean>(OpenApiConstants.HiddenClassKey, component.Class) === true;

const hiddenMethodNames = (component: ArchComponent): string[] =>
  getChainedTypedMetadataList<string>(OpenApiConstants.HiddenMethodsKey, component.Class);

const isHiddenMethod = (method: ArchMethod): boolean => hiddenMethodNames(method.component).includes(method.name);

const isHiddenRoute = (route: ArchRoute): boolean =>
  isHiddenClass(route.controller) || hiddenMethodNames(route.controller).includes(route.handler);

/**
 * Checks that a class-level `@Hidden()` is placed only on `@Controller` components.
 *
 * Class-level `@Hidden()` removes a controller's routes from the OpenAPI document and does nothing
 * anywhere else: on a service, a WebSocket namespace, a `@FrontendController` or any other component
 * it is a mark that looks like it hides something and hides nothing.
 *
 * Detection is exact: the mark is read own-only from each component class, the way the spec builder
 * reads it, so a controller extending a hidden base class is not affected.
 *
 * @example
 * ```typescript
 * import { hiddenOnlyOnControllers } from '@asenajs/asena-openapi/arch';
 *
 * app.verify([hiddenOnlyOnControllers(app)]);
 * ```
 *
 * @param app - Loaded architecture project
 * @returns The rule
 */
export const hiddenOnlyOnControllers = (app: ArchProject): ArchRule =>
  app
    .rule(
      'class-level @Hidden() is placed only on @Controller components',
      app.components().that('is marked @Hidden() at class level', isHiddenClass),
      (component) =>
        component.kind === 'controller'
          ? null
          : {
              message:
                `${component.name} is a ${component.kind}, not a @Controller, so its class-level @Hidden() hides nothing; ` +
                `remove the mark`,
            },
    )
    .because('@Hidden() only removes @Controller routes from the OpenAPI document')
    .allowEmpty();

/**
 * Checks that a method-level `@Hidden()` is placed only on route handlers of a `@Controller`.
 *
 * Method-level `@Hidden()` removes one route from the OpenAPI document. On a method that handles no
 * route - a helper on a controller, a method of a service, a misplaced decorator - it hides nothing,
 * and the route it was meant for is still published.
 *
 * Detection is exact: hidden method names are read across the prototype chain, the way the spec
 * builder reads them, and matched against the routes the architecture model derives from the same
 * route metadata, so a `@Hidden()` route inherited from a base controller passes.
 *
 * @example
 * ```typescript
 * import { hiddenOnlyOnRouteHandlers } from '@asenajs/asena-openapi/arch';
 *
 * app.verify([hiddenOnlyOnRouteHandlers(app)]);
 * ```
 *
 * @param app - Loaded architecture project
 * @returns The rule
 */
export const hiddenOnlyOnRouteHandlers = (app: ArchProject): ArchRule => {
  let handlers: Map<ArchComponent, Set<string>> | undefined;

  const handlesRoute = (component: ArchComponent, name: string): boolean => {
    if (!handlers) {
      handlers = new Map();

      for (const route of app.routes().toArray()) {
        const names = handlers.get(route.controller) ?? new Set<string>();

        names.add(route.handler);
        handlers.set(route.controller, names);
      }
    }

    return handlers.get(component)?.has(name) ?? false;
  };

  return app
    .rule(
      'method-level @Hidden() is placed only on @Controller route handlers',
      app.methods().that('is marked @Hidden()', isHiddenMethod),
      (method) => {
        const { component, name } = method;

        if (component.kind !== 'controller') {
          return {
            message:
              `${component.name}.${name} is marked @Hidden(), but ${component.name} is a ${component.kind}, not a @Controller, ` +
              `so the mark hides nothing; remove it`,
          };
        }

        if (handlesRoute(component, name)) {
          return null;
        }

        return {
          message:
            `${component.name}.${name} is marked @Hidden() but handles no route, so the mark hides nothing; ` +
            `move it to the route method you meant to hide or remove it`,
        };
      },
    )
    .because('@Hidden() only removes @Controller routes from the OpenAPI document')
    .allowEmpty();
};

/**
 * Checks that every `POST`, `PUT` and `PATCH` route published in the OpenAPI document declares its
 * input through a route context contract (`Context.define()`) or a validator.
 *
 * The spec builder describes a request only from the route's contract or validator. A body route
 * with neither is published with no request body and no query or header parameters, so the document
 * tells clients the endpoint takes no input. Routes hidden with `@Hidden()` (on the method, or on the
 * controller class) are not published and are skipped. `GET`, `DELETE` and the other verbs are not
 * checked: a route without input is common there, and its path parameters are documented anyway.
 *
 * Not part of {@link openApiRules.recommended}: a body verb without input (`POST /logout`,
 * `POST /jobs/:id/retry`) is a correct route, and nothing in the architecture model tells it apart
 * from a route that reads an undocumented body. Add it when your API requires every write route to
 * declare its input.
 *
 * @example
 * ```typescript
 * import { documentedRoutesDeclareInput } from '@asenajs/asena-openapi/arch';
 *
 * app.verify([documentedRoutesDeclareInput(app).ignoring(/^POST \/auth\/logout /, 'takes no input')]);
 * ```
 *
 * @param app - Loaded architecture project
 * @returns The rule
 */
export const documentedRoutesDeclareInput = (app: ArchProject): ArchRule =>
  app
    .rule(
      'POST, PUT and PATCH routes in the OpenAPI document declare a contract or validator',
      app
        .routes()
        .method('POST', 'PUT', 'PATCH')
        .that('is published in the OpenAPI document', (route) => !isHiddenRoute(route)),
      (route) =>
        route.contract || route.validator
          ? null
          : {
              message:
                `${route.controller.name}.${route.handler} is published in the OpenAPI document without a request schema; ` +
                `declare its input with a Context.define() contract or a validator, or mark it @Hidden()`,
            },
    )
    .because('the OpenAPI document describes a request only from its contract or validator')
    .allowEmpty();

/**
 * Rule pack for `@asenajs/asena-openapi`.
 *
 * @example
 * ```typescript
 * import { loadArchProject, presets } from '@asenajs/asena/arch';
 * import { openApiRules } from '@asenajs/asena-openapi/arch';
 *
 * const app = await loadArchProject();
 * app.verify([...presets.recommended(app), ...openApiRules.recommended(app)]);
 * ```
 */
export const openApiRules = {
  /**
   * Recommended OpenAPI rules:
   * - {@link hiddenOnlyOnControllers}
   * - {@link hiddenOnlyOnRouteHandlers}
   *
   * {@link documentedRoutesDeclareInput} is opt-in; see its documentation.
   *
   * @param app - Loaded architecture project
   * @returns Array of recommended OpenAPI architecture rules
   */
  recommended: (app: ArchProject): ArchRule[] => [hiddenOnlyOnControllers(app), hiddenOnlyOnRouteHandlers(app)],
};
