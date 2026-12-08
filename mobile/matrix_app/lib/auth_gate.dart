/// Auth gate + login screen: email/password accounts must verify their email
/// before entering the workspace. No device permission is requested at first login.
library;

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'api.dart';
import 'home_screen.dart';

class AuthGate extends StatelessWidget {
  const AuthGate({super.key});
  @override
  Widget build(BuildContext context) {
    return StreamBuilder<User?>(
      stream: FirebaseAuth.instance.authStateChanges(),
      builder: (context, snap) {
        if (snap.connectionState == ConnectionState.waiting) {
          return const Scaffold(body: Center(child: CircularProgressIndicator()));
        }
        final user = snap.data;
        if (user != null) {
          final hasPasswordProvider = user.providerData.any((p) => p.providerId == 'password');
          if (!hasPasswordProvider || user.emailVerified) {
            return HomeScreen(api: MatrixApi.instance);
          }
        }
        return const LoginScreen();
      },
    );
  }
}

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});
  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _email = TextEditingController();
  final _password = TextEditingController();
  bool _busy = false;
  String? _error;
  String? _notice;

  Future<void> _signIn() async {
    setState(() { _busy = true; _error = null; _notice = null; });
    try {
      final credential = await FirebaseAuth.instance.signInWithEmailAndPassword(
        email: _email.text.trim(),
        password: _password.text,
      );
      await credential.user?.reload();
      final user = FirebaseAuth.instance.currentUser;
      if (user != null && !user.emailVerified) {
        var sent = false;
        try {
          await user.sendEmailVerification();
          sent = true;
        } catch (_) {
          // Keep the account blocked if Firebase cannot send the link.
        }
        await FirebaseAuth.instance.signOut();
        setState(() => _notice = sent
            ? 'Verify your email using the link we sent, then sign in again.'
            : 'Your email is not verified yet. We could not send another link; try again later.');
        return;
      }
      await MatrixApi.rememberSignedIn();
    } on FirebaseAuthException catch (e) {
      setState(() => _error = e.message ?? 'Sign-in failed');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _register() async {
    setState(() { _busy = true; _error = null; _notice = null; });
    User? createdUser;
    try {
      final credential = await FirebaseAuth.instance.createUserWithEmailAndPassword(
        email: _email.text.trim(),
        password: _password.text,
      );
      createdUser = credential.user;
      await createdUser?.sendEmailVerification();
      await FirebaseAuth.instance.signOut();
      setState(() => _notice = 'Verification email sent. Confirm your address before signing in.');
    } on FirebaseAuthException catch (e) {
      if (createdUser != null) {
        await FirebaseAuth.instance.signOut();
        setState(() => _error = 'Your account was created, but we could not send the verification email. Try signing in later to request another link.');
      } else {
        setState(() => _error = e.message ?? 'Registration failed');
      }
    } catch (_) {
      if (createdUser != null) {
        await FirebaseAuth.instance.signOut();
        setState(() => _error = 'Your account was created, but we could not send the verification email. Try signing in later to request another link.');
      } else {
        setState(() => _error = 'Registration failed');
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 380),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text('QORVYNA', style: TextStyle(fontSize: 32, fontWeight: FontWeight.w700, letterSpacing: 2)),
                  const SizedBox(height: 4),
                  const Text('Sign in to your AI workspace', style: TextStyle(color: Colors.grey)),
                  const SizedBox(height: 28),
                  TextField(controller: _email, keyboardType: TextInputType.emailAddress, decoration: const InputDecoration(labelText: 'Email', border: OutlineInputBorder())),
                  const SizedBox(height: 12),
                  TextField(controller: _password, obscureText: true, decoration: const InputDecoration(labelText: 'Password', border: OutlineInputBorder())),
                  if (_error != null) ...[const SizedBox(height: 12), Text(_error!, style: const TextStyle(color: Colors.red))],
                  if (_notice != null) ...[const SizedBox(height: 12), Text(_notice!, style: const TextStyle(color: Colors.green))],
                  const SizedBox(height: 16),
                  FilledButton(onPressed: _busy ? null : _signIn, child: _busy ? const CircularProgressIndicator() : const Text('Sign in')),
                  const SizedBox(height: 8),
                  OutlinedButton(onPressed: _busy ? null : _register, child: const Text('Create account')),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
