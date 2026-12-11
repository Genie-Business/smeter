import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import '../../core/links.dart';
import '../../shared/art3d.dart';
import '../../theme/smeter_theme.dart';

/// Sign-in and sign-up screens: a brand header with the title and a 3D icon,
/// and the form on a white sheet below.
class AuthCardScaffold extends StatelessWidget {
  const AuthCardScaffold({
    super.key,
    required this.title,
    required this.art,
    required this.children,
    this.subtitle,
    this.onBack,
    this.showLegal = true,
  });

  final String title;
  final String? subtitle;
  final Art art;
  final List<Widget> children;
  final VoidCallback? onBack;
  final bool showLegal;

  Widget _topBar() => Row(children: [
    if (onBack != null)
      Transform.translate(
        offset: const Offset(-8, 0),
        child: IconButton(
          onPressed: onBack,
          tooltip: 'Back',
          style: IconButton.styleFrom(
            backgroundColor: Colors.white.withValues(alpha: 0.16),
            foregroundColor: Colors.white,
            minimumSize: const Size(44, 44),
          ),
          icon: const Icon(Icons.arrow_back_rounded),
        ),
      ),
    const Spacer(),
    Text('smeter', style: SmeterText.wordmark(size: 26, color: Colors.white)),
    const SizedBox(width: Space.sm),
  ]);

  Widget _heading() => Row(children: [
    Expanded(
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(title, style: SmeterText.title1(color: Colors.white).copyWith(fontSize: 27)),
        if (subtitle != null) ...[
          const SizedBox(height: Space.sm),
          Text(subtitle!, style: SmeterText.body(color: Colors.white.withValues(alpha: 0.88))),
        ],
      ]),
    ),
    const SizedBox(width: Space.sm),
    Container(
      width: 124,
      height: 124,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        gradient: RadialGradient(colors: [Colors.white.withValues(alpha: 0.55), Colors.white.withValues(alpha: 0)]),
      ),
      child: Art3D(art, size: 108, float: true),
    ),
  ]);

  @override
  Widget build(BuildContext context) {
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
        backgroundColor: SmeterColors.surface,
        body: SingleChildScrollView(
          child: Column(children: [
            BrandBackdrop(
              child: Padding(
                padding: EdgeInsets.fromLTRB(
                    Space.xxl, MediaQuery.paddingOf(context).top + Space.sm, Space.lg, 48),
                child: Column(children: [_topBar(), const SizedBox(height: Space.lg), _heading()]),
              ),
            ),
            Transform.translate(
              offset: const Offset(0, -28),
              child: Container(
                width: double.infinity,
                padding: const EdgeInsets.fromLTRB(Space.xxl, Space.xxxl, Space.xxl, 0),
                decoration: const BoxDecoration(
                  color: SmeterColors.surface,
                  borderRadius: BorderRadius.vertical(top: Radius.circular(Radii.xl)),
                ),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  ...children,
                  if (showLegal) ...[const SizedBox(height: Space.xxl), const LegalFooter()],
                ]),
              ),
            ),
          ]),
        ),
      ),
    );
  }
}

InlineSpan _linkSpan(BuildContext context, String text, String url) => WidgetSpan(
  alignment: PlaceholderAlignment.baseline,
  baseline: TextBaseline.alphabetic,
  child: GestureDetector(
    onTap: () => openLink(context, url),
    child: Text(text,
        style: GoogleFonts.dmSans(fontSize: 13, fontWeight: FontWeight.w700, color: SmeterColors.primary)),
  ),
);

class LegalFooter extends StatelessWidget {
  const LegalFooter({super.key, this.prefix = 'By continuing, you agree to our '});

  final String prefix;

  @override
  Widget build(BuildContext context) => Text.rich(
    TextSpan(
      style: GoogleFonts.dmSans(color: SmeterColors.muted, fontSize: 13, height: 1.5),
      children: [
        TextSpan(text: prefix),
        _linkSpan(context, 'Privacy Policy', SmeterLinks.privacy),
        const TextSpan(text: ' and '),
        _linkSpan(context, 'Terms and Conditions', SmeterLinks.terms),
      ],
    ),
    textAlign: TextAlign.center,
  );
}

class AuthSwitchLink extends StatelessWidget {
  const AuthSwitchLink({super.key, required this.prompt, required this.action, required this.onTap});

  final String prompt;
  final String action;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: Space.md),
    child: Wrap(
      alignment: WrapAlignment.center,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        Text(prompt, style: SmeterText.body(color: SmeterColors.muted)),
        TextButton(
          onPressed: onTap,
          style: TextButton.styleFrom(
              padding: const EdgeInsets.symmetric(horizontal: 6), minimumSize: const Size(0, 44)),
          child: Text(action),
        ),
      ],
    ),
  );
}
