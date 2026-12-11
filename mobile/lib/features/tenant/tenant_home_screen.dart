import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/format.dart';
import '../../shared/art3d.dart';
import '../../shared/widgets.dart';
import '../../theme/smeter_theme.dart';
import 'live_display.dart';
import 'tenant_actions.dart';
import 'tenant_repository.dart';

class TenantHomeScreen extends ConsumerWidget {
  const TenantHomeScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final dash = ref.watch(tenantDashboardProvider);
    Future<void> refresh() => ref.refresh(tenantDashboardProvider.future);

    return Scaffold(
      body: AsyncBody<TenantDashboard>(
        value: dash,
        skeleton: const SafeArea(child: SkeletonList()),
        data: (d) {
          final t = d.tenant;
          return HeroScaffold(
            onRefresh: refresh,
            header: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(greeting(), style: SmeterText.small(color: Colors.white70)),
                    const SizedBox(height: 2),
                    Text(t.displayName, style: SmeterText.title1(color: Colors.white)),
                  ]),
                ),
                NotificationBell(unread: d.unread, onTap: () => context.push('/tenant/notifications')),
              ]),
              const SizedBox(height: Space.md),
              Wrap(spacing: Space.sm, runSpacing: Space.sm, children: [
                Pill('Meter ${t.meterId}', icon: Icons.electric_meter_outlined, onDark: true),
                ModeBadge(t.deliveryMode, onDark: true),
              ]),
            ]),
            children: [
              _HeroCard(dash: d, onBuy: () => openBuyPower(context, ref, t)),
              const SizedBox(height: Space.md),
              AppCard(
                padding: const EdgeInsets.symmetric(vertical: Space.lg, horizontal: Space.sm),
                child: Row(children: [
                  QuickAction(art: Art.key, label: 'My tokens', onTap: () => context.go('/tenant/recent')),
                  QuickAction(art: Art.chart, label: 'Usage', onTap: () => context.go('/tenant/usage')),
                  QuickAction(art: Art.bell, label: 'Alerts', onTap: () => context.push('/tenant/notifications')),
                  QuickAction(art: Art.headset, label: 'Help', onTap: () => context.push('/support')),
                ]),
              ),
              const AnnouncementBanner(tenant: true),
              if (t.relayState == 'disconnected')
                const InfoBanner(
                  icon: Icons.power_off_rounded,
                  tone: Tone.danger,
                  title: 'Supply switched off',
                  text: 'Your property owner has disconnected this meter. Contact them to restore power.',
                ),
              if ((d.facility?.fmChargeDue ?? 0) > 0)
                InfoBanner(
                  icon: Icons.pool_rounded,
                  tone: Tone.warn,
                  title: '${naira(d.facility!.fmChargeDue)} facility charge due',
                  text: 'For the power to ${d.facility!.commonLabel}, paid to your facility manager.',
                  actionLabel: 'Pay now',
                  onAction: () async {
                    try {
                      await openPayFacilityCharge(context, ref, t);
                    } catch (e) {
                      if (context.mounted) showError(context, e);
                    }
                  },
                ),
              if ((t.service?.due ?? 0) > 0)
                InfoBanner(
                  icon: Icons.cell_tower_rounded,
                  tone: Tone.warn,
                  title: '${naira(t.service!.due)} meter service charge due',
                  text: 'This keeps your meter online so units arrive automatically. '
                      'Pay it now, or it is added to your next purchase.',
                  actionLabel: 'Pay now',
                  onAction: () async {
                    try {
                      await openPayServiceCharge(context, ref, t);
                    } catch (e) {
                      if (context.mounted) showError(context, e);
                    }
                  },
                ),
              if (t.debt > 0)
                InfoBanner(
                  icon: Icons.account_balance_wallet_outlined,
                  tone: Tone.warn,
                  title: '${naira(t.debt)} outstanding',
                  text: '${t.debtRecoveryPercent.toStringAsFixed(0)}% of each purchase goes towards it until it is cleared.',
                ),
              const SectionHeader('This month'),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: Space.lg),
                child: Row(children: [
                  Expanded(child: StatTile(label: 'Spent', value: naira(d.monthSpend, whole: true), icon: Icons.payments_outlined)),
                  const SizedBox(width: Space.sm),
                  Expanded(child: StatTile(label: 'Units bought', value: units(d.monthUnits), icon: Icons.bolt_rounded)),
                  const SizedBox(width: Space.sm),
                  Expanded(child: StatTile(label: 'Purchases', value: '${d.monthPurchases}', icon: Icons.receipt_long_outlined)),
                ]),
              ),
              if (!t.isManual) ...[
                const SectionHeader('Meter'),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: Space.lg),
                  child: LiveDisplayCard(load: () => ref.read(tenantRepositoryProvider).live()),
                ),
              ],
              SectionHeader(
                'Recent purchases',
                action: d.recent.isEmpty ? null : 'See all',
                onAction: () => context.go('/tenant/recent'),
              ),
              if (d.recent.isEmpty)
                const EmptyState(
                  icon: Icons.bolt_outlined,
                  title: 'No purchases yet',
                  message: 'Your first power purchase takes under a minute.',
                )
              else
                AppCard(
                  padding: const EdgeInsets.symmetric(vertical: Space.xs),
                  child: Column(children: [
                    for (final (i, p) in d.recent.take(4).indexed) ...[
                      if (i > 0) const Divider(indent: 76),
                      PurchaseRow(purchase: p, onTap: () => context.push('/tenant/purchases/${p.reference}')),
                    ],
                  ]),
                ),
              const SizedBox(height: Space.xxxl),
            ],
          );
        },
      ),
    );
  }
}

/// The main card: last token for manual meters, units left for GPRS meters.
class _HeroCard extends StatelessWidget {
  const _HeroCard({required this.dash, required this.onBuy});

  final TenantDashboard dash;
  final VoidCallback onBuy;

  @override
  Widget build(BuildContext context) {
    final t = dash.tenant;
    final last = dash.lastToken;
    return AppCard(
      padding: const EdgeInsets.all(Space.xl),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        if (t.isManual) ...[
          Row(children: [
            Text('LAST TOKEN', style: SmeterText.overline()),
            const Spacer(),
            if (last != null) Text(timeOfDay(last.vendedAt ?? last.createdAt), style: SmeterText.caption()),
          ]),
          const SizedBox(height: Space.md),
          if (last?.token != null) ...[
            TokenDisplay(token: last!.token!, units: last.units, compact: true),
            const SizedBox(height: Space.md),
            Row(children: [
              Expanded(
                child: Text('${units(last.units)} kWh · ${naira(last.amount)}',
                    style: SmeterText.bodyStrong(color: SmeterColors.inkSoft)),
              ),
              TextButton.icon(
                onPressed: () => copyText(context, last.token!.replaceAll('-', ''), 'Token'),
                icon: const Icon(Icons.copy_rounded, size: 18),
                label: const Text('Copy'),
              ),
            ]),
          ] else
            Row(children: [
              Expanded(
                child: Text('Buy power and your token appears here, ready to type into your meter remote.',
                    style: SmeterText.small()),
              ),
              const Art3D(Art.key, size: 84),
            ]),
        ] else ...[
          Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('ESTIMATED UNITS LEFT', style: SmeterText.overline()),
                const SizedBox(height: Space.sm),
                FittedBox(
                  fit: BoxFit.scaleDown,
                  alignment: Alignment.centerLeft,
                  child: Row(crossAxisAlignment: CrossAxisAlignment.baseline, textBaseline: TextBaseline.alphabetic, children: [
                    Text(units(dash.points), style: SmeterText.display(color: SmeterColors.primary).copyWith(fontSize: 44)),
                    const SizedBox(width: 6),
                    Text('kWh', style: SmeterText.title3(color: SmeterColors.muted)),
                  ]),
                ),
              ]),
            ),
            const Art3D(Art.meter, size: 96, float: true),
          ]),
          const SizedBox(height: Space.sm),
          Text('Bought minus what your meter has used. Updates as readings arrive.', style: SmeterText.caption()),
          // Dual-source meter with the second supply sold prepaid: its own balance.
          if (t.prepaidSourceB != null && dash.pointsB != null) ...[
            const SizedBox(height: Space.md),
            Text('${t.prepaidSourceB!.label.toUpperCase()} UNITS LEFT', style: SmeterText.overline()),
            const SizedBox(height: 4),
            Row(crossAxisAlignment: CrossAxisAlignment.baseline, textBaseline: TextBaseline.alphabetic, children: [
              Text(units(dash.pointsB), style: SmeterText.title1(color: SmeterColors.info)),
              const SizedBox(width: 6),
              Text('kWh', style: SmeterText.title3(color: SmeterColors.muted)),
            ]),
          ],
        ],
        const SizedBox(height: Space.lg),
        FilledButton.icon(
          onPressed: onBuy,
          icon: const Icon(Icons.bolt_rounded),
          label: Text(t.dualSource ? 'Buy power' : (t.unitPrice > 0 ? 'Buy power · ${naira(t.unitPrice)}/kWh' : 'Buy power')),
        ),
      ]),
    );
  }
}
