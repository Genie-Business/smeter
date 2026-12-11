import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../theme/smeter_theme.dart';

/// The app's set of 3D icons (assets/3d).
enum Art {
  meter, house, building, key, bolt, hardhat, wallet, bell, receipt, //
  headset, chart, shield, check, common, offline, search, hourglass, people, hero,
}

/// The 3D icon that matches a Material icon, if there is one.
Art? artForIcon(IconData icon) => _byIcon[icon];

final Map<IconData, Art> _byIcon = {
  Icons.bolt_outlined: Art.bolt,
  Icons.bolt_rounded: Art.bolt,
  Icons.receipt_long_outlined: Art.receipt,
  Icons.electric_meter_outlined: Art.meter,
  Icons.pool_rounded: Art.common,
  Icons.engineering_outlined: Art.hardhat,
  Icons.home_work_outlined: Art.building,
  Icons.support_agent_rounded: Art.headset,
  Icons.insights_rounded: Art.chart,
  Icons.notifications_none_rounded: Art.bell,
  Icons.search_off_rounded: Art.search,
  Icons.checklist_rounded: Art.check,
  Icons.sell_outlined: Art.wallet,
  Icons.payments_outlined: Art.wallet,
  Icons.vpn_key_rounded: Art.key,
  Icons.monitor_heart_outlined: Art.meter,
  Icons.history_rounded: Art.hourglass,
  Icons.trending_up_rounded: Art.chart,
};

/// A 3D icon. [float] makes it drift gently up and down (off when the phone
/// asks for reduced motion).
class Art3D extends StatelessWidget {
  const Art3D(this.art, {super.key, this.size = 64, this.float = false});

  final Art art;
  final double size;
  final bool float;

  @override
  Widget build(BuildContext context) {
    final image = Image.asset(
      'assets/3d/${art.name}.webp',
      width: size,
      height: size,
      filterQuality: FilterQuality.medium,
      excludeFromSemantics: true,
    );
    return float && !MediaQuery.of(context).disableAnimations ? _Floating(child: image) : image;
  }
}

class _Floating extends StatefulWidget {
  const _Floating({required this.child});
  final Widget child;

  @override
  State<_Floating> createState() => _FloatingState();
}

class _FloatingState extends State<_Floating> with SingleTickerProviderStateMixin {
  late final _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 3600))..repeat();

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
    animation: _c,
    child: widget.child,
    builder: (_, child) => Transform.translate(offset: Offset(0, 6 * math.sin(_c.value * 2 * math.pi)), child: child),
  );
}

/// A 3D icon on a soft rounded tile, for list rows and quick actions.
class ArtTile extends StatelessWidget {
  const ArtTile(this.art, {super.key, this.size = 52});

  final Art art;
  final double size;

  @override
  Widget build(BuildContext context) => Container(
    width: size,
    height: size,
    alignment: Alignment.center,
    decoration: BoxDecoration(
      borderRadius: BorderRadius.circular(size * 0.32),
      gradient: const LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: [SmeterColors.primaryTint, SmeterColors.primarySoft],
      ),
    ),
    child: Art3D(art, size: size * 0.74),
  );
}

/// What a screen is for: a 3D icon beside a line or two of text.
class ScreenIntro extends StatelessWidget {
  const ScreenIntro(this.art, this.text, {super.key, this.title, this.margin = const EdgeInsets.fromLTRB(16, 8, 16, 16)});

  final Art art;
  final String? title;
  final String text;
  final EdgeInsets margin;

  @override
  Widget build(BuildContext context) => Container(
    margin: margin,
    padding: const EdgeInsets.fromLTRB(16, 14, 12, 14),
    decoration: BoxDecoration(
      borderRadius: BorderRadius.circular(Radii.lg),
      gradient: const LinearGradient(colors: [SmeterColors.primarySoft, SmeterColors.primaryTint]),
    ),
    child: Row(children: [
      Expanded(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (title != null) ...[Text(title!, style: SmeterText.title3()), const SizedBox(height: 2)],
          Text(text, style: SmeterText.small(color: SmeterColors.inkSoft)),
        ]),
      ),
      const SizedBox(width: 12),
      Art3D(art, size: 72),
    ]),
  );
}

/// Brand gradient with soft light blooms, behind heroes and sign-in headers.
class BrandBackdrop extends StatelessWidget {
  const BrandBackdrop({super.key, required this.child, this.borderRadius = BorderRadius.zero});

  final Widget child;
  final BorderRadius borderRadius;

  static Widget _bloom(Color color) => IgnorePointer(
    child: Container(
      width: 300,
      height: 300,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        gradient: RadialGradient(colors: [color, color.withValues(alpha: 0)]),
      ),
    ),
  );

  @override
  Widget build(BuildContext context) => ClipRRect(
    borderRadius: borderRadius,
    child: DecoratedBox(
      decoration: const BoxDecoration(gradient: SmeterColors.heroGradient),
      child: Stack(children: [
        Positioned(right: -90, top: -70, child: _bloom(const Color(0x66E08BEA))),
        Positioned(left: -120, bottom: -120, child: _bloom(const Color(0x33F9C440))),
        child,
      ]),
    ),
  );
}

/// Signed-in person at the top of the profile screens.
class ProfileHeader extends StatelessWidget {
  const ProfileHeader({super.key, required this.name, required this.lines, required this.art, this.onEdit});

  final String name;
  final List<String> lines;
  final Art art;
  final VoidCallback? onEdit;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(horizontal: Space.lg),
    child: BrandBackdrop(
      borderRadius: BorderRadius.circular(Radii.xl),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 20, 14, 20),
        child: Row(children: [
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(name, style: SmeterText.title1(color: Colors.white)),
              const SizedBox(height: 4),
              for (final l in lines) Text(l, style: SmeterText.small(color: Colors.white.withValues(alpha: 0.88))),
              if (onEdit != null) ...[
                const SizedBox(height: 12),
                FilledButton.icon(
                  onPressed: onEdit,
                  style: FilledButton.styleFrom(
                    backgroundColor: Colors.white,
                    foregroundColor: SmeterColors.primary,
                    minimumSize: const Size(0, 44),
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                  ),
                  icon: const Icon(Icons.edit_outlined, size: 18),
                  label: const Text('Edit profile'),
                ),
              ],
            ]),
          ),
          const SizedBox(width: 8),
          Art3D(art, size: 92),
        ]),
      ),
    ),
  );
}

/// Fades and slides a widget in once; [order] staggers a group.
class Reveal extends StatelessWidget {
  const Reveal({super.key, required this.child, this.order = 0});

  final Widget child;
  final int order;

  @override
  Widget build(BuildContext context) {
    if (MediaQuery.of(context).disableAnimations) return child;
    final total = 320 + order * 80;
    return TweenAnimationBuilder<double>(
      tween: Tween(begin: 0, end: 1),
      duration: Duration(milliseconds: total),
      curve: Interval(order * 80 / total, 1, curve: Curves.easeOutCubic),
      child: child,
      builder: (_, v, child) =>
          Opacity(opacity: v, child: Transform.translate(offset: Offset(0, 18 * (1 - v)), child: child)),
    );
  }
}
