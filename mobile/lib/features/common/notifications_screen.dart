import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/format.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../../shared/widgets.dart';
import '../../theme/smeter_theme.dart';
import '../facility/facility_data.dart';
import '../landlord/landlord_repository.dart';
import '../tenant/tenant_repository.dart';

class NotificationsScreen extends ConsumerStatefulWidget {
  const NotificationsScreen({super.key});

  @override
  ConsumerState<NotificationsScreen> createState() =>
      _NotificationsScreenState();
}

class _NotificationsScreenState extends ConsumerState<NotificationsScreen> {
  @override
  void initState() {
    super.initState();
    // Opening the list marks everything read; badges refresh on return.
    Future.microtask(() async {
      try {
        final role = ref.read(sessionProvider).role;
        if (role == Role.fm) {
          await ref.read(fmRepositoryProvider).markNotificationsRead();
          ref.invalidate(fmProfileProvider);
        } else if (role == Role.tenant) {
          await ref.read(tenantRepositoryProvider).markNotificationsRead();
          ref.invalidate(tenantDashboardProvider);
        } else {
          await ref.read(landlordRepositoryProvider).markNotificationsRead();
          ref.invalidate(landlordDashboardProvider);
        }
      } catch (_) {
        /* badge just stays until next refresh */
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final provider = switch (ref.watch(sessionProvider).role) {
      Role.tenant => tenantNotificationsProvider,
      Role.fm => fmNotificationsProvider,
      _ => landlordNotificationsProvider,
    };
    final value = ref.watch(provider);
    return Scaffold(
      appBar: AppBar(title: const Text('Notifications')),
      body: AsyncBody<List<AppNotification>>(
        value: value,
        skeleton: const SkeletonList(hero: false),
        onRefresh: () => ref.refresh(provider.future),
        data: (list) {
          if (list.isEmpty) {
            return ListView(
              children: const [
                EmptyState(
                  icon: Icons.notifications_none_rounded,
                  title: "You're all caught up",
                  message:
                      'Payments, tokens and meter alerts will show up here.',
                ),
              ],
            );
          }
          final groups = groupByDay(list, (n) => n.createdAt);
          return ListView(
            padding: const EdgeInsets.only(bottom: Space.xxxl),
            children: [
              for (final (label, items) in groups) ...[
                DayHeader(label),
                AppCard(
                  padding: const EdgeInsets.symmetric(vertical: Space.xs),
                  child: Column(
                    children: [
                      for (final (i, n) in items.indexed) ...[
                        if (i > 0) const Divider(indent: 72),
                        _NotificationTile(
                          n: n,
                          role: ref.watch(sessionProvider).role,
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ],
          );
        },
      ),
    );
  }
}

(IconData, Tone) _look(String kind) => switch (kind) {
  'vended' || 'payment' => (Icons.bolt_rounded, Tone.success),
  'vend_failed' || 'audit' => (Icons.report_gmailerrorred_rounded, Tone.warn),
  'meter_event' || 'relay' => (Icons.warning_amber_rounded, Tone.danger),
  'security' => (Icons.shield_outlined, Tone.info),
  'mode' => (Icons.swap_horiz_rounded, Tone.info),
  'service' => (Icons.cell_tower_rounded, Tone.brand),
  'power' => (Icons.swap_horiz_rounded, Tone.brand),
  'tariff' => (Icons.sell_outlined, Tone.brand),
  'tenant_joined' => (Icons.person_add_alt_rounded, Tone.success),
  _ => (Icons.notifications_none_rounded, Tone.brand),
};

/// Where a notification's action button goes, for the signed-in role.
(String, String)? _actionTarget(String? action, Role? role) {
  if (action == null) return null;
  if (role == Role.tenant) {
    return switch (action) {
      'tokens' => ('My tokens', '/tenant/recent'),
      'usage' => ('See usage', '/tenant/usage'),
      'live' => ('Open live meter', '/tenant'),
      'buy' => ('Buy power', '/tenant'),
      'home' => ('Go to home', '/tenant'),
      'support' => ('Get help', '/support'),
      _ => null,
    };
  }
  if (role == Role.fm) {
    return switch (action) {
      'meter' || 'live' => ('Open meters', '/fm/meters'),
      'home' => ('Go to home', '/fm'),
      'support' => ('Get help', '/support'),
      _ => null,
    };
  }
  return switch (action) {
    'meter' || 'live' => ('Open meters', '/landlord/meters'),
    'home' => ('Go to home', '/landlord'),
    'support' => ('Get help', '/support'),
    _ => null,
  };
}

/// The opened notification: what happened, more detail and the next steps.
Future<void> _openNotification(
  BuildContext context,
  AppNotification n,
  Role? role,
) {
  final (icon, tone) = _look(n.kind);
  final (fg, bg) = toneColors(tone);
  final target = _actionTarget(n.action, role);
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (sheet) => SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(Space.xl, 0, Space.xl, Space.xl),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Container(
                  width: 44,
                  height: 44,
                  decoration: BoxDecoration(color: bg, shape: BoxShape.circle),
                  child: Icon(icon, color: fg, size: 22),
                ),
                const SizedBox(width: Space.md),
                Expanded(child: Text(n.title, style: SmeterText.title3())),
              ],
            ),
            const SizedBox(height: Space.sm),
            Text(
              '${dayLabel(n.createdAt)} · ${timeOfDay(n.createdAt)}',
              style: SmeterText.caption(),
            ),
            const SizedBox(height: Space.lg),
            Text(n.body, style: SmeterText.body()),
            if (n.details != null && n.details!.isNotEmpty) ...[
              const SizedBox(height: Space.md),
              Text(n.details!, style: SmeterText.small()),
            ],
            if (n.steps.isNotEmpty) ...[
              const SizedBox(height: Space.lg),
              Text('NEXT STEPS', style: SmeterText.overline()),
              const SizedBox(height: Space.sm),
              for (final (i, step) in n.steps.indexed)
                Padding(
                  padding: const EdgeInsets.only(bottom: Space.sm),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Container(
                        width: 22,
                        height: 22,
                        alignment: Alignment.center,
                        decoration: const BoxDecoration(
                          color: SmeterColors.primaryTint,
                          shape: BoxShape.circle,
                        ),
                        child: Text(
                          '${i + 1}',
                          style: SmeterText.caption(
                            color: SmeterColors.primary,
                          ),
                        ),
                      ),
                      const SizedBox(width: Space.sm),
                      Expanded(child: Text(step, style: SmeterText.small())),
                    ],
                  ),
                ),
            ],
            if (target != null) ...[
              const SizedBox(height: Space.lg),
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  onPressed: () {
                    Navigator.of(sheet).pop();
                    context.go(target.$2);
                  },
                  child: Text(target.$1),
                ),
              ),
            ],
          ],
        ),
      ),
    ),
  );
}

class _NotificationTile extends StatelessWidget {
  const _NotificationTile({required this.n, required this.role});

  final AppNotification n;
  final Role? role;

  @override
  Widget build(BuildContext context) {
    final (icon, tone) = _look(n.kind);
    final (fg, bg) = toneColors(tone);
    return InkWell(
      onTap: () => _openNotification(context, n, role),
      child: Padding(
        padding: const EdgeInsets.symmetric(
          horizontal: Space.lg,
          vertical: Space.md,
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Container(
              width: 40,
              height: 40,
              decoration: BoxDecoration(color: bg, shape: BoxShape.circle),
              child: Icon(icon, color: fg, size: 20),
            ),
            const SizedBox(width: Space.md),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          n.title,
                          style: n.read
                              ? SmeterText.bodyStrong(
                                  color: SmeterColors.inkSoft,
                                )
                              : SmeterText.bodyStrong(),
                        ),
                      ),
                      if (!n.read)
                        Container(
                          width: 8,
                          height: 8,
                          decoration: const BoxDecoration(
                            color: SmeterColors.primary,
                            shape: BoxShape.circle,
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 2),
                  Text(n.body, style: SmeterText.small()),
                  const SizedBox(height: 4),
                  Text(timeOfDay(n.createdAt), style: SmeterText.caption()),
                ],
              ),
            ),
            const SizedBox(width: Space.xs),
            const Icon(
              Icons.chevron_right_rounded,
              color: SmeterColors.muted,
              size: 20,
            ),
          ],
        ),
      ),
    );
  }
}
