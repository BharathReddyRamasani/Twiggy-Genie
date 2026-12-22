import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AuthPage } from './pages/AuthPage';
import { CheckoutPage } from './pages/CheckoutPage';
import { DiscoverPage } from './pages/DiscoverPage';
import { GenieWorkspacePage } from './pages/GenieWorkspacePage';
import { OrderDetailPage, OrdersPage } from './pages/OrdersPage';
import { ProfilePage } from './pages/ProfilePage';
import { RestaurantMenuPage } from './pages/RestaurantMenuPage';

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
      <BrowserRouter>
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
      </BrowserRouter>
    </AuthProvider>
  );
}
