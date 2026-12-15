// Dashboard-এর তিনটি recharts চার্ট আলাদা ফাইলে — Dashboard.tsx এটাকে lazy()
// দিয়ে লোড করে, যাতে ভারী `charts` chunk-এর জন্য অপেক্ষা না করেই কার্ড/পরিসংখ্যান
// আগে দেখা যায় (docs/MOBILE_APP_PLAN.md ধাপ ৪)।
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { PIE_COLORS, C } from "../theme/colors";
import { useLanguage } from "../context/AppSettingsContext";
import { useMediaQuery } from "../hooks/useMediaQuery";
import type { DashboardData } from "../types";

export interface DashboardChartsProps {
  incomeData: DashboardData["incomeData"];
  deptData: DashboardData["deptData"];
  attendanceData: DashboardData["attendanceData"];
}

export default function DashboardCharts({ incomeData, deptData, attendanceData }: DashboardChartsProps) {
  const { t } = useLanguage();
  const isMobile = useMediaQuery("(max-width: 768px)");

  return (
    <>
      <div className="charts-row dash-charts-row">
        <div className="dash-chart-card">
          <h3 className="dash-chart-card__title">{t.dashboard.incomeExpenseMonthly}</h3>
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={incomeData} barSize={12}>
              <CartesianGrid strokeDasharray="3 3" stroke={C.border} />
              <XAxis dataKey="month" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} tickFormatter={(v) => Number(v) / 1000 + "k"} />
              <Tooltip formatter={(v) => "৳" + Number(v).toLocaleString()} />
              <Bar dataKey="income" name={t.dashboard.income} fill={C.teal} radius={[4, 4, 0, 0]} />
              <Bar dataKey="expense" name={t.dashboard.expense} fill={C.rose} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>

        <div className="dash-chart-card">
          <h3 className="dash-chart-card__title">{t.dashboard.studentsByDepartment}</h3>
          <ResponsiveContainer width="100%" height={200}>
            <PieChart>
              <Pie
                data={deptData}
                cx="50%"
                cy="50%"
                outerRadius={isMobile ? 60 : 75}
                dataKey="value"
                label={({ name, value }) => `${name}: ${value}`}
                labelLine={false}
                fontSize={11}
              >
                {deptData.map((_, i) => (
                  <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                ))}
              </Pie>
              <Tooltip />
            </PieChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="dash-chart-card dash-chart-card--spaced">
        <h3 className="dash-chart-card__title">{t.dashboard.weeklyAttendance}</h3>
        <ResponsiveContainer width="100%" height={160}>
          <LineChart data={attendanceData}>
            <CartesianGrid strokeDasharray="3 3" stroke={C.border} />
            <XAxis dataKey="day" tick={{ fontSize: 11 }} />
            <YAxis tick={{ fontSize: 11 }} />
            <Tooltip />
            <Line type="monotone" dataKey="present" name={t.dashboard.present} stroke={C.emerald} strokeWidth={2} dot={{ r: 4 }} />
            <Line type="monotone" dataKey="absent" name={t.dashboard.absent} stroke={C.rose} strokeWidth={2} dot={{ r: 4 }} />
            <Line type="monotone" dataKey="late" name={t.attendance.late} stroke={C.amber} strokeWidth={2} dot={{ r: 4 }} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </>
  );
}
