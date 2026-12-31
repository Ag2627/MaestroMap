// src/layouts/AppLayout.jsx
import React from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { HomeButton } from '../components/HomeButton';

const AppLayout = () => {
  const { pathname } = useLocation();
  const dashboard = /^\/dashboard\/?$/i.test(pathname);
  return (
    <div>
    
      <main>
        <Outlet />
      </main>

      {!dashboard && <HomeButton />}
    </div>
  );
};

export default AppLayout;