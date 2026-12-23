import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { GenieProvider } from './context/GenieContext';
import { AuthPage } from './pages/AuthPage';
import { GenieWorkspacePage } from './pages/GenieWorkspacePage';

// Route-level code splitting for fast initial mobile/desktop load
const DiscoverPage = lazy(() => import('./pages/DiscoverPage').then((m) => ({ default: m.DiscoverPage })));
const RestaurantMenuPage = lazy(() => import('./pages/RestaurantMenuPage').then((m) => ({ default: m.RestaurantMenuPage })));
const CheckoutPage = lazy(() => import('./pages/CheckoutPage').then((m) => ({ default: m.CheckoutPage })));
const OrdersPage = lazy(() => import('./pages/OrdersPage').then((m) => ({ default: m.OrdersPage })));
const OrderDetailPage = lazy(() => import('./pages/OrdersPage').then((m) => ({ default: m.OrderDetailPage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })));

function PageLoader() {
  return (
    <div className="min-h-screen bg-warm-ivory flex items-center justify-center text-muted-gray-green text-[14px]">
      Loading...
    </div>
  );
}

function Protected({ children }: { children: React.ReactNode }) {
  const { token, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen bg-warm-ivory flex items-center justify-center text-muted-gray-green">
        Loading Twiggy Genie...
      </div>
    );
  }
  if (!token) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export function App() {
  return (
    <AuthProvider>
      <GenieProvider>
        <BrowserRouter>
          <Suspense fallback={<PageLoader />}>
            <Routes>
              <Route path="/login" element={<AuthPage mode="login" />} />
              <Route path="/signup" element={<AuthPage mode="signup" />} />
              <Route path="/onboarding" element={<Protected><ProfilePage /></Protected>} />
              <Route path="/" element={<Protected><GenieWorkspacePage /></Protected>} />
              <Route path="/discover" element={<Protected><DiscoverPage /></Protected>} />
              <Route path="/restaurants/:id" element={<Protected><RestaurantMenuPage /></Protected>} />
              <Route path="/cart" element={<Protected><CheckoutPage /></Protected>} />
              <Route path="/checkout" element={<Protected><CheckoutPage /></Protected>} />
              <Route path="/orders" element={<Protected><OrdersPage /></Protected>} />
              <Route path="/orders/:id" element={<Protected><OrderDetailPage /></Protected>} />
              <Route path="/profile" element={<Protected><ProfilePage /></Protected>} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </BrowserRouter>
      </GenieProvider>
    </AuthProvider>
  );
}
