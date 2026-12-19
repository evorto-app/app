import { isPlatformServer } from '@angular/common';
import {
  DOCUMENT,
  effect,
  inject,
  Injectable,
  PLATFORM_ID,
  RendererFactory2,
  REQUEST_CONTEXT,
  signal,
} from '@angular/core';
import { Meta, Title } from '@angular/platform-browser';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { Permission } from '../../shared/permissions/permissions';
import {
  ClientTenantConfig,
  toClientTenantConfig,
} from '../../shared/rpc-contracts/app-rpcs/config.rpcs';
import { Context } from '../../types/custom/context';
import { PlatformAdministratorAuthority } from '../../types/custom/platform-authority';
import { AppRpc } from './effect-rpc-angular-client';

// Material surface colors, shared by standard and increased-contrast modes.
const themeColors = {
  classic: { dark: '#0f1416', light: '#f6fafd' },
  esn: { dark: '#0f1418', light: '#f5faff' },
  evorto: { dark: '#131410', light: '#fcf9f2' },
} satisfies Record<
  ClientTenantConfig['theme'],
  { dark: string; light: string }
>;

export interface LinkPreview {
  readonly description: string;
  readonly imageUrl: null | string;
  readonly title: string;
  readonly url: string;
}

@Injectable({
  providedIn: 'root',
})
export class ConfigService {
  public readonly permissionsSignal = signal<Permission[]>([]);
  public readonly platformAuthoritySignal =
    signal<null | PlatformAdministratorAuthority>(null);
  public readonly tenantSignal = signal<ClientTenantConfig | null>(null);

  public get permissions(): Permission[] {
    return this.permissionsSignal();
  }

  public get platformAuthority(): null | PlatformAdministratorAuthority {
    return this.platformAuthoritySignal();
  }

  public get publicConfig() {
    return this._publicConfig;
  }

  /** True only while the server renders a page for a signed-out visitor. */
  public get signedOutServerRender(): boolean {
    return this.requestContext !== null && !this.requestContext.user;
  }

  public get tenant(): ClientTenantConfig {
    return this._tenant;
  }

  private _publicConfig!: {
    googleMapsApiKey: string;
  };
  private _tenant!: ClientTenantConfig;

  private readonly rpc = AppRpc.injectClient();

  private currentTenantQuery = injectQuery(() =>
    this.rpc.config.tenant.queryOptions(),
  );

  private document = inject(DOCUMENT);
  private linkPreview: LinkPreview | null = null;
  private readonly meta = inject(Meta);
  private readonly platformId = inject(PLATFORM_ID);

  private renderer = inject(RendererFactory2).createRenderer(null, null);
  private readonly requestContext = inject(REQUEST_CONTEXT) as Context | null;

  private readonly title = inject(Title);
  private pageTitle: null | string | undefined;

  constructor() {
    effect(() => {
      const currentTenant = this.currentTenantQuery.data();
      if (currentTenant) {
        this.applyTenantConfig(currentTenant);
      }
    });
  }

  public async initialize() {
    if (isPlatformServer(this.platformId)) {
      const requestContext = this.requestContext;
      if (requestContext === null) {
        throw new ServerRequestContextRequiredError();
      }

      this.applyTenantConfig(toClientTenantConfig(requestContext.tenant));
      this.permissionsSignal.set([...requestContext.permissions]);
      this.platformAuthoritySignal.set(
        requestContext.platformAuthority ?? null,
      );
      this._publicConfig = await this.rpc.config.public.call();
      return;
    }

    const [tenant, permissions, platformAuthority, pub] = await Promise.all([
      this.rpc.config.tenant.call(),
      this.rpc.config.permissions.call(),
      this.rpc.config.platformAuthority.call(),
      this.rpc.config.public.call(),
    ]);

    this.applyTenantConfig(tenant);
    this.permissionsSignal.set([...permissions]);
    this.platformAuthoritySignal.set(platformAuthority);

    this._publicConfig = pub;
  }

  /**
   * Describe the current page to link previews. `null` returns to the
   * organization's own description without any page details.
   */
  public updateLinkPreview(preview: LinkPreview | null): void {
    this.linkPreview = preview;
    this.updateMetaTag(
      'name',
      'description',
      preview?.description ?? this.tenant.seoDescription,
    );
    this.updateMetaTag('name', 'twitter:card', preview && 'summary');
    this.updateMetaTag('property', 'og:description', preview?.description);
    this.updateMetaTag('property', 'og:image', preview?.imageUrl);
    this.updateMetaTag('property', 'og:site_name', preview && this.tenant.name);
    this.updateMetaTag('property', 'og:title', preview?.title);
    this.updateMetaTag('property', 'og:type', preview && 'website');
    this.updateMetaTag('property', 'og:url', preview?.url);
  }

  public updateTitle(title: null | string): void {
    this.pageTitle = title;
    this.title.setTitle(
      title
        ? `${title} | ${this.tenant.name}`
        : (this.tenant.seoTitle ?? this.tenant.name),
    );
  }

  private applyTenantConfig(tenant: ClientTenantConfig): void {
    const previousTheme = this.tenantSignal()?.theme;
    if (previousTheme && previousTheme !== tenant.theme) {
      this.renderer.removeClass(
        this.document.documentElement,
        `theme-${previousTheme}`,
      );
    }
    this.renderer.addClass(
      this.document.documentElement,
      `theme-${tenant.theme}`,
    );
    for (const colorScheme of ['light', 'dark'] as const) {
      const media = `(prefers-color-scheme: ${colorScheme})`;
      this.meta.updateTag(
        {
          content: themeColors[tenant.theme][colorScheme],
          media,
          name: 'theme-color',
        },
        `name='theme-color'][media='${media}'`,
      );
    }

    this._tenant = tenant;
    this.tenantSignal.set(tenant);
    // Preserve the server-rendered title while the browser hydrates. The router
    // supplies the active page title after its first navigation completes.
    if (this.pageTitle !== undefined || isPlatformServer(this.platformId)) {
      this.updateTitle(this.pageTitle ?? null);
    }
    this.updateFavicon(tenant.faviconUrl ?? 'favicon.ico');
    this.updateLinkPreview(this.linkPreview);
  }

  private updateFavicon(href: string): void {
    const existingIcon =
      this.document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    const icon = existingIcon ?? this.renderer.createElement('link');

    this.renderer.setAttribute(icon, 'rel', 'icon');
    this.renderer.setAttribute(icon, 'href', href);
    if (!existingIcon) {
      this.renderer.appendChild(this.document.head, icon);
    }
  }

  private updateMetaTag(
    attribute: 'name' | 'property',
    key: string,
    content: null | string | undefined,
  ): void {
    if (content) {
      this.meta.updateTag({ [attribute]: key, content });
    } else {
      this.meta.removeTag(`${attribute}='${key}'`);
    }
  }
}

export class ServerRequestContextRequiredError extends Error {
  public constructor() {
    super(
      'ConfigService requires Angular REQUEST_CONTEXT during server-side initialization',
    );
    this.name = 'ServerRequestContextRequiredError';
  }
}
